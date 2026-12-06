import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Envelope } from "../protocol/schema.js";
import { appendAuditLog } from "./audit.js";

export type InboxStatus = "UNREAD" | "CLAIMED" | "ANSWERED";
export type OutboxStatus = "PENDING" | "RETRYING" | "SENT" | "FAILED";
export type ThreadStatus = "OPEN" | "PROPOSED_RESOLVE" | "RESOLVED" | "NEEDS_HUMAN";

const CLAIM_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface ThreadEvent {
  seq: number;
  kind: "message" | "status" | "delivery";
  direction?: "IN" | "OUT";
  intent?: Envelope["intent"];
  message_id?: string;
  delivery_status?: OutboxStatus;
  last_error?: string;
  thread_status?: ThreadStatus;
  timestamp: string;
}

export interface InboxRecord {
  status: InboxStatus;
  received_at: string;
  claimed_at?: string;
  answered_at?: string;
  envelope: Envelope;
}

export interface OutboxRecord {
  status: OutboxStatus;
  target_url: string;
  attempts: number;
  max_attempts: number;
  next_retry_at: number;
  created_at: string;
  sent_at?: string;
  last_error?: string;
  envelope: Envelope;
}

export interface ThreadRecord {
  thread_id: string;
  topic: string;
  peer_url?: string;
  turn: number;
  max_turns: number;
  status: ThreadStatus;
  proposed_by?: string;
  last_direction?: "IN" | "OUT";
  seq?: number;
  updated_at: string;
}

export interface ThreadHistoryEntry {
  direction: "IN" | "OUT";
  turn: number;
  intent: Envelope["intent"];
  timestamp: string;
  from: string;
  summary: string;
}

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export class WalkieStore {
  private readonly inboxDir: string;
  private readonly outboxDir: string;
  private readonly threadsDir: string;
  private readonly eventsDir: string;
  private readonly inFlight = new Set<string>();
  private readonly eventListeners = new Set<(threadId: string, event: ThreadEvent) => void>();
  private retryTimer: NodeJS.Timeout | null = null;
  private tokenResolver?: (targetUrl: string) => string | undefined;

  constructor(
    public readonly dataDir: string,
    opts?: { tokenResolver?: (targetUrl: string) => string | undefined },
  ) {
    this.tokenResolver = opts?.tokenResolver;
    this.inboxDir = path.join(dataDir, "inbox");
    this.outboxDir = path.join(dataDir, "outbox");
    this.threadsDir = path.join(dataDir, "threads");
    this.eventsDir = path.join(dataDir, "thread-events");
    mkdirSync(this.inboxDir, { recursive: true });
    mkdirSync(this.outboxDir, { recursive: true });
    mkdirSync(this.threadsDir, { recursive: true });
    mkdirSync(this.eventsDir, { recursive: true });
  }

  setTokenResolver(resolver: (targetUrl: string) => string | undefined): void {
    this.tokenResolver = resolver;
  }

  private readJson<T>(filePath: string): T | null {
    if (!existsSync(filePath)) return null;
    try {
      return JSON.parse(readFileSync(filePath, "utf8")) as T;
    } catch {
      return null;
    }
  }

  private writeJson(filePath: string, data: unknown): void {
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
    renameSync(tmpPath, filePath);
  }

  // --- Threads ---

  getThread(threadId: string): ThreadRecord | null {
    return this.readJson<ThreadRecord>(path.join(this.threadsDir, `${safeId(threadId)}.json`));
  }

  saveThread(thread: ThreadRecord): void {
    const previous = this.getThread(thread.thread_id);
    thread.updated_at = new Date().toISOString();
    thread.seq = previous?.seq ?? thread.seq ?? 0;
    this.writeJson(path.join(this.threadsDir, `${safeId(thread.thread_id)}.json`), thread);
    if ((previous && previous.status !== thread.status) || (!previous && thread.status !== "OPEN")) {
      const event = this.appendThreadEvent(thread.thread_id, {
        kind: "status",
        thread_status: thread.status,
      });
      thread.seq = event.seq;
      thread.updated_at = event.timestamp;
    }
  }

  onThreadEvent(listener: (threadId: string, event: ThreadEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  getThreadEvents(threadId: string, sinceSeq = 0): ThreadEvent[] {
    const events = this.readJson<ThreadEvent[]>(
      path.join(this.eventsDir, `${safeId(threadId)}.json`),
    ) ?? [];
    return events.filter((event) => event.seq > sinceSeq);
  }

  private appendThreadEvent(
    threadId: string,
    detail: Omit<ThreadEvent, "seq" | "timestamp">,
  ): ThreadEvent {
    const thread = this.getThread(threadId);
    if (!thread) throw new Error(`Cannot append event for missing thread ${threadId}`);
    const event: ThreadEvent = {
      ...detail,
      seq: (thread.seq ?? 0) + 1,
      timestamp: new Date().toISOString(),
    };
    thread.seq = event.seq;
    thread.updated_at = event.timestamp;
    this.writeJson(path.join(this.threadsDir, `${safeId(threadId)}.json`), thread);
    const eventsPath = path.join(this.eventsDir, `${safeId(threadId)}.json`);
    const events = this.readJson<ThreadEvent[]>(eventsPath) ?? [];
    events.push(event);
    this.writeJson(eventsPath, events.slice(-200));
    for (const listener of this.eventListeners) listener(threadId, event);
    return event;
  }

  listThreads(): Array<ThreadRecord & { unread_count: number }> {
    this.expireStaleClaims();
    const unreadByThread = new Map<string, number>();

    for (const f of readdirSync(this.inboxDir).filter((n) => n.endsWith(".json"))) {
      const rec = this.readJson<InboxRecord>(path.join(this.inboxDir, f));
      if (rec && (rec.status === "UNREAD" || rec.status === "CLAIMED")) {
        const tid = rec.envelope.thread_id;
        unreadByThread.set(tid, (unreadByThread.get(tid) ?? 0) + 1);
      }
    }

    return readdirSync(this.threadsDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => this.readJson<ThreadRecord>(path.join(this.threadsDir, f)))
      .filter((t): t is ThreadRecord => t !== null)
      .map((t) => ({
        ...t,
        last_direction: t.last_direction ?? this.getThreadHistory(t.thread_id, 1).at(-1)?.direction,
        unread_count: unreadByThread.get(t.thread_id) ?? 0,
      }))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  getThreadHistory(threadId: string, limit = 10): ThreadHistoryEntry[] {
    const entries: ThreadHistoryEntry[] = [];

    for (const f of readdirSync(this.inboxDir).filter((n) => n.endsWith(".json"))) {
      const rec = this.readJson<InboxRecord>(path.join(this.inboxDir, f));
      if (rec && rec.envelope.thread_id === threadId) {
        entries.push({
          direction: "IN",
          turn: rec.envelope.turn,
          intent: rec.envelope.intent,
          timestamp: rec.envelope.timestamp,
          from: rec.envelope.sender.agent_id,
          summary: rec.envelope.body.summary,
        });
      }
    }

    for (const f of readdirSync(this.outboxDir).filter((n) => n.endsWith(".json"))) {
      const rec = this.readJson<OutboxRecord>(path.join(this.outboxDir, f));
      if (rec && rec.envelope.thread_id === threadId) {
        entries.push({
          direction: "OUT",
          turn: rec.envelope.turn,
          intent: rec.envelope.intent,
          timestamp: rec.envelope.timestamp,
          from: rec.envelope.sender.agent_id,
          summary: rec.envelope.body.summary,
        });
      }
    }

    entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return entries.slice(-limit);
  }

  private applyIntentToThread(thread: ThreadRecord, envelope: Envelope): void {
    thread.turn = Math.max(thread.turn, envelope.turn);
    if (envelope.intent === "PROPOSE_RESOLVE") {
      thread.status = "PROPOSED_RESOLVE";
      thread.proposed_by = envelope.sender.agent_id;
    } else if (envelope.intent === "CONFIRM_RESOLVE") {
      if (thread.status === "PROPOSED_RESOLVE" && thread.proposed_by !== envelope.sender.agent_id) {
        thread.status = "RESOLVED";
      }
    } else if (envelope.intent === "NEEDS_HUMAN") {
      thread.status = "NEEDS_HUMAN";
    } else if (thread.status === "PROPOSED_RESOLVE") {
      // Peer pushed back with QUESTION / EVIDENCE / LIVE_ARM instead of confirming
      thread.status = "OPEN";
      thread.proposed_by = undefined;
    }
  }

  // --- Inbox (Crash-Safe + Idempotent + Lease Expiry) ---

  expireStaleClaims(): number {
    const files = readdirSync(this.inboxDir).filter((f) => f.endsWith(".json"));
    const nowMs = Date.now();
    let reverted = 0;

    for (const f of files) {
      const fullPath = path.join(this.inboxDir, f);
      const rec = this.readJson<InboxRecord>(fullPath);
      if (!rec || rec.status !== "CLAIMED" || !rec.claimed_at) continue;

      const claimedMs = Date.parse(rec.claimed_at);
      if (!Number.isNaN(claimedMs) && nowMs - claimedMs >= CLAIM_TTL_MS) {
        rec.status = "UNREAD";
        rec.claimed_at = undefined;
        this.writeJson(fullPath, rec);
        reverted += 1;
      }
    }
    return reverted;
  }

  receiveIncoming(
    envelope: Envelope,
    authenticatedPeerUrl?: string,
  ): { duplicate: boolean; record: InboxRecord } {
    const file = path.join(this.inboxDir, `${safeId(envelope.message_id)}.json`);
    const existing = this.readJson<InboxRecord>(file);
    if (existing) {
      return { duplicate: true, record: existing };
    }

    const record: InboxRecord = {
      status: "UNREAD",
      received_at: new Date().toISOString(),
      envelope,
    };
    this.writeJson(file, record);
    appendAuditLog(this.dataDir, "IN", envelope);

    const storedThread = this.getThread(envelope.thread_id);
    const thread = storedThread ?? {
      thread_id: envelope.thread_id,
      topic: envelope.topic,
      peer_url: authenticatedPeerUrl,
      turn: 0,
      max_turns: envelope.max_turns,
      status: "OPEN" as ThreadStatus,
      updated_at: new Date().toISOString(),
    };
    this.applyIntentToThread(thread, envelope);
    thread.last_direction = "IN";
    this.saveThread(thread);
    const messageEvent = this.appendThreadEvent(envelope.thread_id, {
      kind: "message",
      direction: "IN",
      intent: envelope.intent,
      message_id: envelope.message_id,
    });
    thread.seq = messageEvent.seq;
    thread.updated_at = messageEvent.timestamp;

    return { duplicate: false, record };
  }

  readInbox(opts: {
    status?: "pending" | "unread" | "all";
    threadId?: string;
    limit?: number;
  } = {}): InboxRecord[] {
    this.expireStaleClaims();
    const mode = opts.status ?? "pending";
    const files = readdirSync(this.inboxDir).filter((f) => f.endsWith(".json"));
    const records: { file: string; rec: InboxRecord }[] = [];

    for (const f of files) {
      const fullPath = path.join(this.inboxDir, f);
      const rec = this.readJson<InboxRecord>(fullPath);
      if (!rec) continue;
      if (opts.threadId && rec.envelope.thread_id !== opts.threadId) continue;

      const match =
        mode === "all" ||
        (mode === "unread" && rec.status === "UNREAD") ||
        (mode === "pending" && (rec.status === "UNREAD" || rec.status === "CLAIMED"));

      if (match) records.push({ file: fullPath, rec });
    }

    records.sort((a, b) => a.rec.received_at.localeCompare(b.rec.received_at));
    const sliced = opts.limit ? records.slice(0, opts.limit) : records;

    // Only transition UNREAD -> CLAIMED when actively pulling pending/unread items
    if (mode !== "all") {
      const now = new Date().toISOString();
      for (const item of sliced) {
        if (item.rec.status === "UNREAD") {
          item.rec.status = "CLAIMED";
          item.rec.claimed_at = now;
          this.writeJson(item.file, item.rec);
        }
      }
    }

    return sliced.map((x) => x.rec);
  }

  peekPendingSummary() {
    this.expireStaleClaims();
    const files = readdirSync(this.inboxDir).filter((f) => f.endsWith(".json"));
    const pending: InboxRecord[] = [];

    for (const f of files) {
      const rec = this.readJson<InboxRecord>(path.join(this.inboxDir, f));
      if (rec && (rec.status === "UNREAD" || rec.status === "CLAIMED")) {
        pending.push(rec);
      }
    }

    pending.sort((a, b) => a.received_at.localeCompare(b.received_at));

    return {
      pending_count: pending.length,
      unread_count: pending.filter((r) => r.status === "UNREAD").length,
      items: pending.map((r) => ({
        status: r.status,
        thread_id: r.envelope.thread_id,
        topic: r.envelope.topic,
        from: r.envelope.sender.agent_id,
        intent: r.envelope.intent,
        turn: r.envelope.turn,
        max_turns: r.envelope.max_turns,
        summary: r.envelope.body.summary,
      })),
    };
  }

  markThreadAnswered(threadId: string): number {
    const files = readdirSync(this.inboxDir).filter((f) => f.endsWith(".json"));
    let updated = 0;
    const now = new Date().toISOString();

    for (const f of files) {
      const fullPath = path.join(this.inboxDir, f);
      const rec = this.readJson<InboxRecord>(fullPath);
      if (!rec) continue;
      if (rec.envelope.thread_id === threadId && rec.status === "CLAIMED") {
        rec.status = "ANSWERED";
        rec.answered_at = now;
        this.writeJson(fullPath, rec);
        updated += 1;
      }
    }
    return updated;
  }

  // --- Disk-First Outbox + Exponential Backoff Worker ---

  queueOutgoing(targetUrl: string, envelope: Envelope, thread: ThreadRecord): OutboxRecord {
    const record: OutboxRecord = {
      status: "PENDING",
      target_url: targetUrl.replace(/\/+$/, ""),
      attempts: 0,
      max_attempts: 5,
      next_retry_at: Date.now(),
      created_at: new Date().toISOString(),
      envelope,
    };

    const file = path.join(this.outboxDir, `${safeId(envelope.message_id)}.json`);
    this.writeJson(file, record);

    this.applyIntentToThread(thread, envelope);
    thread.last_direction = "OUT";
    this.saveThread(thread);
    this.markThreadAnswered(envelope.thread_id);
    const event = this.appendThreadEvent(envelope.thread_id, {
      kind: "delivery",
      direction: "OUT",
      intent: envelope.intent,
      message_id: envelope.message_id,
      delivery_status: record.status,
    });
    thread.seq = event.seq;
    thread.updated_at = event.timestamp;

    // Kick off non-blocking delivery immediately
    void this.deliverFile(file);
    return record;
  }

  listOutbox(): OutboxRecord[] {
    return readdirSync(this.outboxDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => this.readJson<OutboxRecord>(path.join(this.outboxDir, f)))
      .filter((r): r is OutboxRecord => r !== null)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  retryFailed(messageId?: string): number {
    const files = readdirSync(this.outboxDir).filter((f) => f.endsWith(".json"));
    let count = 0;

    for (const f of files) {
      const fullPath = path.join(this.outboxDir, f);
      const rec = this.readJson<OutboxRecord>(fullPath);
      if (!rec) continue;
      if (messageId && rec.envelope.message_id !== messageId) continue;
      if (rec.status === "FAILED") {
        rec.attempts = 0;
        rec.next_retry_at = Date.now();
        rec.last_error = undefined;
        this.updateDeliveryStatus(fullPath, rec, "PENDING");
        this.writeJson(fullPath, rec);
        void this.deliverFile(fullPath);
        count += 1;
      }
    }
    return count;
  }

  startOutboxWorker(): void {
    if (this.retryTimer) return;
    this.retryTimer = setInterval(() => {
      const files = readdirSync(this.outboxDir).filter((f) => f.endsWith(".json"));
      const now = Date.now();
      for (const f of files) {
        const fullPath = path.join(this.outboxDir, f);
        const rec = this.readJson<OutboxRecord>(fullPath);
        if (rec && (rec.status === "PENDING" || rec.status === "RETRYING") && rec.next_retry_at <= now) {
          void this.deliverFile(fullPath);
        }
      }
    }, 1000);
  }

  stopOutboxWorker(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private async deliverFile(filePath: string): Promise<void> {
    if (this.inFlight.has(filePath)) return;
    const rec = this.readJson<OutboxRecord>(filePath);
    if (!rec || (rec.status !== "PENDING" && rec.status !== "RETRYING")) return;

    this.inFlight.add(filePath);
    try {
      this.updateDeliveryStatus(filePath, rec, "RETRYING");
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "ngrok-skip-browser-warning": "true",
      };
      const token = this.tokenResolver?.(rec.target_url);
      if (token) {
        headers["x-walkie-token"] = token;
      }

      const res = await fetch(`${rec.target_url}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify(rec.envelope),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });

      if (res.ok) {
        const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
        if (!contentType.includes("application/json")) {
          const preview = (await res.text().catch(() => "")).slice(0, 120);
          throw new Error(
            `Expected application/json from ${rec.target_url}, got "${contentType || "none"}" (${preview})`,
          );
        }

        rec.sent_at = new Date().toISOString();
        rec.last_error = undefined;
        this.updateDeliveryStatus(filePath, rec, "SENT");
        this.writeJson(filePath, rec);
        appendAuditLog(this.dataDir, "OUT", rec.envelope);
        return;
      }

      const bodyText = await res.text().catch(() => "");
      if (res.status >= 400 && res.status < 500) {
        // 4xx: fail fast, retrying won't fix a bad schema or auth error
        rec.attempts += 1;
        rec.last_error = `HTTP ${res.status}: ${bodyText.slice(0, 200)}`;
        this.updateDeliveryStatus(filePath, rec, "FAILED");
        this.writeJson(filePath, rec);
        return;
      }

      throw new Error(`HTTP ${res.status}: ${bodyText.slice(0, 200)}`);
    } catch (err) {
      rec.attempts += 1;
      rec.last_error = err instanceof Error ? err.message : String(err);

      if (rec.attempts >= rec.max_attempts) {
        this.updateDeliveryStatus(filePath, rec, "FAILED");
      } else {
        // Exponential backoff: 1s -> 2s -> 4s -> 8s -> 16s
        const backoffMs = 1000 * Math.pow(2, rec.attempts - 1);
        rec.next_retry_at = Date.now() + backoffMs;
      }
      this.writeJson(filePath, rec);
    } finally {
      this.inFlight.delete(filePath);
    }
  }

  private updateDeliveryStatus(
    filePath: string,
    record: OutboxRecord,
    status: OutboxStatus,
  ): void {
    if (record.status === status) return;
    record.status = status;
    this.writeJson(filePath, record);
    this.appendThreadEvent(record.envelope.thread_id, {
      kind: "delivery",
      direction: "OUT",
      intent: record.envelope.intent,
      message_id: record.envelope.message_id,
      delivery_status: status,
      ...(status === "FAILED" && record.last_error ? { last_error: record.last_error } : {}),
    });
  }
}