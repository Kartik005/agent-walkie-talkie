import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveDataDir } from "./config.js";

export interface BriefOptions {
  repoRoot?: string;
  copy?: boolean;
  noGit?: boolean;
  threadId?: string;
  last?: number;
}

interface TurnEntry {
  message_id?: string;
  direction: "IN" | "OUT";
  turn: number;
  intent: string;
  service: string;
  summary: string;
  timestamp: string;
}

const CTO_PACK_FILES = ["CTO.md", "ROADMAP.md", "STATE.md", "DECISIONS.md", "MAP.md"] as const;
const MAX_GIT_LINES = 40;
const MAX_GIT_CHARS = 4000;

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function escapeUntrusted(text: string): string {
  return text.replace(/<\/untrusted_peer_message>/gi, "</untrusted_peer_message_escaped>");
}

function runGit(repoRoot: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trimEnd();
  } catch {
    return null;
  }
}

function capOutput(raw: string): string {
  if (!raw.trim()) return "(clean)";
  let text = raw;
  if (text.length > MAX_GIT_CHARS) {
    text = `${text.slice(0, MAX_GIT_CHARS)}\n... (truncated)`;
  }
  const lines = text.split(/\r?\n/);
  if (lines.length > MAX_GIT_LINES) {
    return `${lines.slice(0, MAX_GIT_LINES).join("\n")}\n... (+${lines.length - MAX_GIT_LINES} more lines)`;
  }
  return text;
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function pushEnvelopeTurn(
  byId: Map<string, TurnEntry>,
  direction: "IN" | "OUT",
  envelope: Record<string, unknown>,
): void {
  if (typeof envelope.turn !== "number" || typeof envelope.intent !== "string") return;
  const sender = (envelope.sender ?? {}) as Record<string, unknown>;
  const body = (envelope.body ?? {}) as Record<string, unknown>;
  const messageId = typeof envelope.message_id === "string" ? envelope.message_id : undefined;
  const key = messageId ?? `${direction}:${envelope.turn}:${String(envelope.timestamp ?? "")}`;
  if (byId.has(key)) return;
  byId.set(key, {
    message_id: messageId,
    direction,
    turn: envelope.turn,
    intent: envelope.intent,
    service: typeof sender.service === "string" ? sender.service : "unknown",
    summary: typeof body.summary === "string" ? body.summary : "",
    timestamp: typeof envelope.timestamp === "string" ? envelope.timestamp : "",
  });
}

function collectThreadTurns(dataDir: string, threadId: string, last: number): TurnEntry[] {
  const byId = new Map<string, TurnEntry>();
  const scanBox = (subDir: "inbox" | "outbox", direction: "IN" | "OUT") => {
    const dir = path.join(dataDir, subDir);
    if (!existsSync(dir)) return;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      const rec = readJsonSafe<{ envelope?: Record<string, unknown> }>(path.join(dir, file));
      if (rec?.envelope?.thread_id === threadId) {
        pushEnvelopeTurn(byId, direction, rec.envelope);
      }
    }
  };

  scanBox("inbox", "IN");
  scanBox("outbox", "OUT");

  const logsRoot = path.join(dataDir, "logs");
  const safeThreadFile = `${safeId(threadId)}.jsonl`;
  if (existsSync(logsRoot)) {
    for (const dayDir of readdirSync(logsRoot)) {
      const logFile = path.join(logsRoot, dayDir, safeThreadFile);
      if (!existsSync(logFile)) continue;
      for (const line of readFileSync(logFile, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as {
            direction?: "IN" | "OUT";
            envelope?: Record<string, unknown>;
          };
          if (entry.envelope && (entry.direction === "IN" || entry.direction === "OUT")) {
            pushEnvelopeTurn(byId, entry.direction, entry.envelope);
          }
        } catch {
          // Skip malformed audit line
        }
      }
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => a.turn - b.turn || a.timestamp.localeCompare(b.timestamp))
    .slice(-last);
}

export function buildBrief(opts: BriefOptions = {}): string {
  const repoRoot = path.resolve(opts.repoRoot ?? process.cwd());
  const repoName = path.basename(repoRoot);
  const branch = opts.noGit
    ? "(skipped)"
    : (runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "no-git");
  const sha = opts.noGit
    ? "(skipped)"
    : (runGit(repoRoot, ["rev-parse", "--short", "HEAD"]) ?? "no-git");

  const sections: string[] = [
    `# Walkie CTO Brief — ${repoName}`,
    `- Repo: ${repoName} | Branch: ${branch} | HEAD: ${sha} | Generated: ${new Date().toISOString()}`,
  ];

  const ktDir = path.join(repoRoot, "docs", "kt");
  for (const name of CTO_PACK_FILES) {
    const filePath = path.join(ktDir, name);
    sections.push(`## docs/kt/${name}`);
    if (existsSync(filePath)) {
      sections.push(readFileSync(filePath, "utf8").trimEnd());
    } else {
      sections.push(`_Missing: docs/kt/${name} (skipped)_`);
    }
  }

  if (!opts.noGit) {
    const status = runGit(repoRoot, ["status", "--short"]);
    const diffStat = runGit(repoRoot, ["diff", "--stat"]);
    sections.push(
      "## Git Working Tree",
      "### git status --short",
      "```text",
      status === null ? "(not a git repository)" : capOutput(status),
      "```",
      "### git diff --stat",
      "```text",
      diffStat === null ? "(not a git repository)" : capOutput(diffStat),
      "```",
    );
  }

  if (opts.threadId) {
    const last = opts.last ?? 3;
    const dataDir = resolveDataDir(repoRoot);
    const turns = collectThreadTurns(dataDir, opts.threadId, last);
    sections.push(`## Thread ${opts.threadId} (last ${last} turns)`);
    if (turns.length === 0) {
      sections.push(`_No local turns found for thread ${opts.threadId}._`);
    } else {
      for (const t of turns) {
        const safeSummary = escapeUntrusted(t.summary);
        sections.push(
          `- Turn ${t.turn} [${t.intent}] (${t.direction}) from ${t.service}: <untrusted_peer_message>${safeSummary}</untrusted_peer_message>`,
        );
      }
    }
  }

  return `${sections.join("\n\n")}\n`;
}

export function copyToClipboard(text: string): { ok: boolean; tool?: string; error?: string } {
  const candidates: Array<{ cmd: string; args: string[] }> =
    process.platform === "win32"
      ? [{ cmd: "clip", args: [] }]
      : process.platform === "darwin"
        ? [{ cmd: "pbcopy", args: [] }]
        : [
            { cmd: "wl-copy", args: [] },
            { cmd: "xclip", args: ["-selection", "clipboard"] },
          ];

  let lastError = "no clipboard tool available";
  const input = process.platform === "win32" ? Buffer.from(text, "utf16le") : text;
  for (const candidate of candidates) {
    const res = spawnSync(candidate.cmd, candidate.args, {
      input,
      encoding: "utf8",
      stdio: ["pipe", "ignore", "pipe"],
    });
    if (!res.error && res.status === 0) {
      return { ok: true, tool: candidate.cmd };
    }
    lastError = res.error?.message ?? (res.stderr?.trim() || `exit ${res.status}`);
  }
  return { ok: false, error: lastError };
}

export function runBrief(opts: BriefOptions = {}): void {
  const bundle = buildBrief(opts);
  process.stdout.write(bundle);
  if (opts.copy) {
    const copied = copyToClipboard(bundle);
    if (copied.ok) {
      process.stderr.write(`[walkie brief] Copied brief to clipboard via ${copied.tool}.\n`);
    } else {
      process.stderr.write(
        `[walkie brief] Clipboard copy skipped (${copied.error}); brief written to stdout.\n`,
      );
    }
  }
}
