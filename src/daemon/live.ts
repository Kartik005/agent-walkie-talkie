import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { scrubText } from "../protocol/scrubber.js";

const MAX_CAPTURED_LINES = 200;
const POLL_INTERVAL_MS = 250;

export interface LiveWatchSnapshot {
  correlation_id: string;
  log_path: string;
  status: "WATCHING" | "STOPPED" | "EXPIRED";
  started_at: string;
  expires_at: string;
  matched_count: number;
  truncated: boolean;
  redactions: number;
  lines: string[];
}

interface ActiveWatch {
  correlationId: string;
  logPath: string;
  status: "WATCHING" | "STOPPED" | "EXPIRED";
  startedAt: string;
  expiresAtMs: number;
  offset: number;
  partialLine: string;
  lines: string[];
  truncated: boolean;
  redactions: number;
  timer: NodeJS.Timeout | null;
}

export class LiveLogWatcher {
  private readonly watches = new Map<string, ActiveWatch>();

  startWatch(opts: {
    correlationId: string;
    logPath: string;
    timeoutSec?: number;
  }): LiveWatchSnapshot {
    const resolvedPath = path.resolve(opts.logPath);
    const timeoutSec = Math.min(Math.max(opts.timeoutSec ?? 60, 5), 300);

    // Replace any existing watch with the same correlation_id
    this.stopWatch(opts.correlationId);

    // Start at current EOF so historical logs are completely ignored
    const initialOffset = existsSync(resolvedPath) ? statSync(resolvedPath).size : 0;

    const watch: ActiveWatch = {
      correlationId: opts.correlationId,
      logPath: resolvedPath,
      status: "WATCHING",
      startedAt: new Date().toISOString(),
      expiresAtMs: Date.now() + timeoutSec * 1000,
      offset: initialOffset,
      partialLine: "",
      lines: [],
      truncated: false,
      redactions: 0,
      timer: null,
    };

    watch.timer = setInterval(() => this.poll(watch), POLL_INTERVAL_MS);
    this.watches.set(opts.correlationId, watch);
    return this.toSnapshot(watch);
  }

  capture(correlationId: string, stop = false): LiveWatchSnapshot | null {
    const watch = this.watches.get(correlationId);
    if (!watch) return null;

    if (watch.status === "WATCHING") {
      // Do one final synchronous read before returning
      this.poll(watch, stop);
      if (stop && watch.status === "WATCHING") {
        this.finishWatch(watch, "STOPPED");
      }
    }

    return this.toSnapshot(watch);
  }

  stopWatch(correlationId: string): boolean {
    const watch = this.watches.get(correlationId);
    if (!watch) return false;
    this.finishWatch(watch, "STOPPED");
    return true;
  }

  stopAll(): void {
    for (const watch of this.watches.values()) {
      if (watch.timer) {
        clearInterval(watch.timer);
        watch.timer = null;
      }
    }
    this.watches.clear();
  }

  private poll(watch: ActiveWatch, flushPartial = false): void {
    if (watch.status !== "WATCHING") return;

    if (existsSync(watch.logPath)) {
      const size = statSync(watch.logPath).size;

      // Handle log rotation / truncation
      if (size < watch.offset) {
        watch.offset = 0;
        watch.partialLine = "";
      }

      if (size > watch.offset) {
        const bytesToRead = size - watch.offset;
        const buf = Buffer.alloc(bytesToRead);
        const fd = openSync(watch.logPath, "r");
        try {
          readSync(fd, buf, 0, bytesToRead, watch.offset);
        } finally {
          closeSync(fd);
        }

        watch.offset = size;
        const chunk = watch.partialLine + buf.toString("utf8");
        const parts = chunk.split(/\r?\n/);
        watch.partialLine = parts.pop() ?? "";

        for (const line of parts) {
          this.processLine(watch, line);
        }
      }
    }

    if (flushPartial && watch.partialLine) {
      this.processLine(watch, watch.partialLine);
      watch.partialLine = "";
    }

    if (Date.now() >= watch.expiresAtMs && watch.status === "WATCHING") {
      if (watch.partialLine) {
        this.processLine(watch, watch.partialLine);
        watch.partialLine = "";
      }
      this.finishWatch(watch, "EXPIRED");
    }
  }

  private processLine(watch: ActiveWatch, line: string): void {
    if (!line.includes(watch.correlationId)) return;

    if (watch.lines.length >= MAX_CAPTURED_LINES) {
      watch.truncated = true;
      return;
    }

    const scrubbed = scrubText(line);
    watch.redactions += scrubbed.count;
    watch.lines.push(scrubbed.text);
  }

  private finishWatch(watch: ActiveWatch, status: "STOPPED" | "EXPIRED"): void {
    watch.status = status;
    if (watch.timer) {
      clearInterval(watch.timer);
      watch.timer = null;
    }
  }

  private toSnapshot(watch: ActiveWatch): LiveWatchSnapshot {
    return {
      correlation_id: watch.correlationId,
      log_path: watch.logPath,
      status: watch.status,
      started_at: watch.startedAt,
      expires_at: new Date(watch.expiresAtMs).toISOString(),
      matched_count: watch.lines.length,
      truncated: watch.truncated,
      redactions: watch.redactions,
      lines: [...watch.lines],
    };
  }
}