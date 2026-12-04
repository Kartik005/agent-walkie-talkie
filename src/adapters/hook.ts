interface HookInput {
  hook_event_name?: string;
}

interface SummaryItem {
  status: string;
  thread_id: string;
  topic: string;
  from: string;
  intent: string;
  turn: number;
  max_turns: number;
  summary: string;
}

interface InboxSummary {
  pending_count: number;
  unread_count: number;
  items: SummaryItem[];
}

function readStdinSafe(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => resolve(""), 200);
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
  });
}

export async function runClaudeHook(port: number): Promise<void> {
  const rawStdin = await readStdinSafe();
  let eventName = "UserPromptSubmit";
  if (rawStdin.trim()) {
    try {
      const parsed = JSON.parse(rawStdin) as HookInput;
      if (parsed.hook_event_name) eventName = parsed.hook_event_name;
    } catch {
      // Ignore malformed stdin
    }
  }

  let summary: InboxSummary | null = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/local/inbox/summary`, {
      signal: AbortSignal.timeout(400),
    });
    if (!res.ok) return;
    summary = (await res.json()) as InboxSummary;
  } catch {
    // Daemon not running -> stay completely silent (zero solo-coding friction)
    return;
  }

  if (!summary || summary.pending_count === 0) return;

  const hasResolved = summary.items.some((item) => item.intent === "CONFIRM_RESOLVE");
  const lines = summary.items.map((item) => {
    const tag = item.intent === "CONFIRM_RESOLVE" ? "RESOLVED" : item.status;
    return `- [${tag}] ${item.thread_id} (${item.topic}) Turn ${item.turn}/${item.max_turns} [${item.intent}] from ${item.from}: "${item.summary}"`;
  });

  const userAlert =
    `Walkie-Talkie: ${summary.pending_count} pending peer message(s) (${summary.unread_count} unread):\n` +
    `${lines.join("\n")}\n` +
    (hasResolved
      ? `A peer confirmed resolution. Call walkie_inbox to read the confirmation and present the Resolution Summary.`
      : `Ask whether to handle this here or in a separate git worktree, or run walkie_inbox.`);

  const output: Record<string, unknown> = {
    systemMessage: userAlert,
  };

  if (eventName === "SessionStart" || eventName === "UserPromptSubmit") {
    output.hookSpecificOutput = {
      hookEventName: eventName,
      additionalContext:
        `[WALKIE-TALKIE INBOX ALERT]\n${lines.join("\n")}\n` +
        (hasResolved
          ? `A thread has been closed with CONFIRM_RESOLVE. Call walkie_inbox for that thread and present a concise Resolution Summary (Root Cause, Changes Made, Verification, Human Follow-Ups) to the developer.`
          : `Before touching unrelated code, briefly notify the developer of the incoming thread and ask if they want to handle it in this session or open a fresh git worktree. Then call walkie_inbox when ready.`),
    };
  }

  process.stdout.write(`${JSON.stringify(output)}\n`);
}