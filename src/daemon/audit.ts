import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { Envelope } from "../protocol/schema.js";

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function appendAuditLog(
  dataDir: string,
  direction: "IN" | "OUT",
  envelope: Envelope
): void {
  const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const dir = path.join(dataDir, "logs", day);
  mkdirSync(dir, { recursive: true });

  const file = path.join(dir, `${safeId(envelope.thread_id)}.jsonl`);
  const entry = JSON.stringify({
    logged_at: new Date().toISOString(),
    direction,
    envelope,
  });

  appendFileSync(file, `${entry}\n`, "utf8");
}