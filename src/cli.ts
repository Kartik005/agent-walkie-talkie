#!/usr/bin/env node
import { runInit } from "./adapters/init.js";
import { runClaudeHook } from "./adapters/hook.js";
import { startMcpServer } from "./mcp/server.js";
import path from "node:path";
import { startDaemon } from "./daemon/server.js";

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = "true";
      }
    }
  }
  return flags;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const port = Number(flags.port ?? 6789);
  const baseUrl = `http://127.0.0.1:${port}`;

  if (command === "daemon") {
    const dataDir = path.resolve(flags["data-dir"] ?? ".walkie");
    startDaemon({ port, dataDir, publicUrl: flags["public-url"] });
    return;
  }

  if (command === "mcp") {
    await startMcpServer();
    return;
  }

  if (command === "hook") {
    await runClaudeHook(port);
    return;
  }

  if (command === "init") {
    const agentArg = flags.agent ?? "all";
    if (agentArg !== "copilot" && agentArg !== "claude" && agentArg !== "all") {
      console.error("--agent must be 'copilot', 'claude', or 'all'");
      process.exit(1);
    }
    const targetDir = path.resolve(flags.dir ?? process.cwd());
    runInit({
      targetDir,
      agent: agentArg,
      port,
      developer: flags.dev ?? "dev",
      service: flags.service ?? path.basename(targetDir),
    });
    return;
  }

  if (command === "send") {
    const payload = {
      target_url: flags.to,
      repo_path: flags.repo ?? process.cwd(),
      developer: flags.dev ?? "dev",
      service: flags.service ?? "local-service",
      model: flags.model ?? "cli-test",
      effort: flags.effort ?? "high",
      thread_id: flags.thread,
      topic: flags.topic ?? "debug-session",
      intent: flags.intent ?? "QUESTION",
      max_turns: flags["max-turns"] ? Number(flags["max-turns"]) : 8,
      body: {
        summary: flags.summary ?? "No summary provided",
        details: flags.details ?? "",
        claims: flags.proof
          ? [{ statement: flags.summary ?? "Claim", proof: flags.proof }]
          : [],
        ask: flags.ask ?? null,
      },
    };

    const res = await fetch(`${baseUrl}/local/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    console.log(await res.text());
    return;
  }

  if (command === "inbox") {
    const qs = new URLSearchParams({ status: flags.status ?? "pending" });
    if (flags.thread) qs.set("thread_id", flags.thread);
    const res = await fetch(`${baseUrl}/local/inbox?${qs.toString()}`);
    console.log(await res.text());
    return;
  }

  if (command === "outbox") {
    const res = await fetch(`${baseUrl}/local/outbox`);
    console.log(await res.text());
    return;
  }

  if (command === "retry") {
    const res = await fetch(`${baseUrl}/local/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message_id: flags.id }),
    });
    console.log(await res.text());
    return;
  }

  console.log(`Usage:
  walkie init   [--dir <path>] [--agent copilot|claude|all] [--port 6789] [--dev <name>] [--service <svc>]
  walkie daemon [--port 6789] [--data-dir .walkie] [--public-url https://...]
  walkie mcp
  walkie hook   [--port 6789]
  walkie send   [--port 6789] --to <url> --topic <t> --intent <I> --summary <s> [--details <d>] [--thread <id>]
  walkie inbox  [--port 6789] [--status pending|unread|all] [--thread <id>]
  walkie outbox [--port 6789]
  walkie retry  [--port 6789] [--id <message_id>]`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});