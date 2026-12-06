#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInit } from "./adapters/init.js";
import { runClaudeHook } from "./adapters/hook.js";
import { runBrief } from "./brief.js";
import { startMcpServer } from "./mcp/server.js";
import { findFreePort, findLiveDaemonForRepo, probeDaemonHealth, unregisterLocalPeer } from "./daemon/registry.js";
import { localAuthHeaders, readLocalSecret, validatePublicUrl } from "./daemon/auth.js";
import { isLoopbackUrl, startDaemon, type DaemonHandle } from "./daemon/server.js";
import { startAutoTunnel, type TunnelHandle } from "./daemon/tunnel.js";
import { DEFAULT_MAX_TURNS } from "./protocol/schema.js";
import { envMaxTurns, envPort, loadConfig, resolveDataDir } from "./config.js";

function readPackageVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.resolve(here, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string> } {
  const positional: string[] = [];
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
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function waitUntilListening(server: http.Server): Promise<void> {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", (err) => reject(err));
  });
}

async function stopExistingRepoDaemon(repoRoot: string, dataDir: string): Promise<void> {
  const existing = await findLiveDaemonForRepo(repoRoot, dataDir);
  if (!existing) return;
  const secretDir = existing.health.data_dir ?? existing.entry.data_dir ?? dataDir;
  try {
    await fetch(`http://127.0.0.1:${existing.entry.port}/_shutdown`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...localAuthHeaders(readLocalSecret(secretDir)),
      },
      redirect: "error",
      signal: AbortSignal.timeout(1000),
    });
    await new Promise((r) => setTimeout(r, 250));
  } catch {
    // Already exited
  }
  unregisterLocalPeer(existing.entry.port);
}

function attachGracefulShutdown(daemon: DaemonHandle, getTunnel: () => TunnelHandle | null): void {
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    console.log("\nShutting down walkie daemon and tunnel...");
    getTunnel()?.stop();
    unregisterLocalPeer(daemon.port);
    void daemon.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function performHandshake(opts: {
  peerUrl: string;
  peerToken?: string;
  ownPublicUrl: string;
  localToken: string;
  service: string;
}): Promise<string> {
  const maxAttempts = 6;
  let lastError = "Unknown handshake error";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "ngrok-skip-browser-warning": "true",
      };
      if (opts.peerToken) {
        headers["x-walkie-token"] = opts.peerToken;
      }

      const res = await fetch(`${opts.peerUrl}/handshake`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          public_url: opts.ownPublicUrl,
          token: opts.localToken,
          peer_name: opts.service,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });

      if (res.status >= 400 && res.status < 500) {
        const body = await res.text().catch(() => "");
        throw Object.assign(
          new Error(`Handshake rejected (HTTP ${res.status}): ${body.slice(0, 200)}`),
          { fatal: true },
        );
      }

      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (res.ok && contentType.includes("application/json")) {
        const data = (await res.json()) as { ok?: boolean; peer_name?: string };
        if (data.ok && data.peer_name) {
          return data.peer_name;
        }
      }

      lastError = `HTTP ${res.status} (${contentType || "no content-type"})`;
    } catch (err) {
      if ((err as { fatal?: boolean })?.fatal) throw err;
      lastError = err instanceof Error ? err.message : String(err);
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  throw new Error(`Handshake with ${opts.peerUrl} failed after ${maxAttempts} attempts: ${lastError}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  const repoRoot = path.resolve(flags["repo-root"] ?? process.cwd());
  const service = flags.service ?? path.basename(repoRoot);
  const version = readPackageVersion();
  const effectiveDataDir = resolveDataDir(repoRoot, flags["data-dir"]);
  const config = loadConfig({ repoRoot, dataDir: effectiveDataDir });

  // Resolve local port + auth headers for CLI utility commands
  const resolveLocalPort = async (): Promise<number> => {
    if (flags.port) {
      const value = Number(flags.port);
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error("Invalid --port: expected integer from 1 to 65535");
      }
      return value;
    }
    const env = envPort();
    if (env !== undefined) return env;
    const live = await findLiveDaemonForRepo(repoRoot, effectiveDataDir);
    return live?.entry.port ?? config.port;
  };

  const resolveControlHeaders = async (port: number): Promise<Record<string, string>> => {
    let secret = readLocalSecret(effectiveDataDir);
    if (!secret) {
      const health = await probeDaemonHealth(port, 250);
      if (health?.data_dir) secret = readLocalSecret(health.data_dir);
    }
    return localAuthHeaders(secret);
  };

  if (command === "host") {
    const publicUrlFlag = flags["public-url"]?.trim()
      ? validatePublicUrl(flags["public-url"])
      : undefined;
    const dataDir = effectiveDataDir;
    await stopExistingRepoDaemon(repoRoot, dataDir);
    const configuredPort =
      flags.port !== undefined
        ? Number(flags.port)
        : envPort() ?? config.port;
    if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
      throw new Error("Invalid port: expected integer from 1 to 65535");
    }
    const port = flags.port !== undefined || envPort() !== undefined
      ? configuredPort
      : await findFreePort(configuredPort);
    const token = flags.token?.trim() || `wlk_${randomBytes(6).toString("hex")}`;
    let tunnel: TunnelHandle | null = null;

    const daemon = startDaemon({
      port,
      dataDir,
      publicUrl: publicUrlFlag,
      token,
      repoRoot,
      service,
      version,
    });
    attachGracefulShutdown(daemon, () => tunnel);
    await waitUntilListening(daemon.server);

    let publicUrl = flags["public-url"]?.trim().replace(/\/+$/, "");
    if (!publicUrl) {
      console.log("Starting quick tunnel (cloudflared -> ngrok)...");
      try {
        tunnel = await startAutoTunnel(port);
        publicUrl = tunnel.url;
        daemon.setPublicUrl(publicUrl);
      } catch (err) {
        await daemon.close();
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    }

    console.log(`\nShare this single command with your peer (paste in their terminal):`);
    console.log(`  walkie join ${publicUrl} --token ${token}\n`);
    console.log("Waiting for peer to join... (Press Ctrl+C to stop)");
    return;
  }

  if (command === "join") {
    const rawPeerUrl = positional[0] ?? flags.url;
    const peerToken = flags.token?.trim();
    if (!rawPeerUrl) {
      console.error("Usage: walkie join <peer_url> --token <token> [--public-url <url>] [--port <p>]");
      process.exit(1);
    }

    const peerUrl = rawPeerUrl.trim().replace(/\/+$/, "");
    if (!isLoopbackUrl(peerUrl) && !peerToken) {
      console.error("Missing --token <token> for remote peer.");
      process.exit(1);
    }

    const ownPublicUrlFlag = flags["public-url"]?.trim()
      ? validatePublicUrl(flags["public-url"])
      : undefined;
    const dataDir = effectiveDataDir;
    await stopExistingRepoDaemon(repoRoot, dataDir);
    const configuredPort =
      flags.port !== undefined
        ? Number(flags.port)
        : envPort() ?? config.port;
    if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
      throw new Error("Invalid port: expected integer from 1 to 65535");
    }
    const port = flags.port !== undefined || envPort() !== undefined
      ? configuredPort
      : await findFreePort(configuredPort);
    const localToken = `wlk_${randomBytes(6).toString("hex")}`;
    let tunnel: TunnelHandle | null = null;

    const daemon = startDaemon({
      port,
      dataDir,
      publicUrl: ownPublicUrlFlag,
      token: localToken,
      repoRoot,
      service,
      version,
    });
    attachGracefulShutdown(daemon, () => tunnel);
    await waitUntilListening(daemon.server);

    let ownPublicUrl = flags["public-url"]?.trim().replace(/\/+$/, "");
    if (!ownPublicUrl) {
      if (isLoopbackUrl(peerUrl)) {
        ownPublicUrl = `http://127.0.0.1:${port}`;
      } else {
        console.log("Starting quick tunnel (cloudflared -> ngrok)...");
        try {
          tunnel = await startAutoTunnel(port);
          ownPublicUrl = tunnel.url;
          daemon.setPublicUrl(ownPublicUrl);
        } catch (err) {
          await daemon.close();
          console.error(err instanceof Error ? err.message : String(err));
          process.exit(1);
        }
      }
    }

    try {
      console.log(`Handshaking with ${peerUrl}...`);
      const remotePeerName = await performHandshake({
        peerUrl,
        peerToken,
        ownPublicUrl,
        localToken,
        service,
      });

      daemon.registerPeer({
        url: peerUrl,
        token: peerToken,
        label: remotePeerName,
      });

      console.log(`\nConnected to ${remotePeerName}. Run /walkie in your agent.`);
      console.log("(Press Ctrl+C to disconnect and stop tunnel)");
    } catch (err) {
      tunnel?.stop();
      await daemon.close();
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    return;
  }

  if (command === "daemon") {
    const dataDir = effectiveDataDir;
    const configuredPort =
      flags.port !== undefined
        ? Number(flags.port)
        : envPort() ?? config.port;
    if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
      throw new Error("Invalid port: expected integer from 1 to 65535");
    }
    const port = flags.port !== undefined || envPort() !== undefined
      ? configuredPort
      : await findFreePort(configuredPort);
    const publicUrl = flags["public-url"]?.trim()
      ? validatePublicUrl(flags["public-url"])
      : undefined;
    let token = flags.token?.trim() || undefined;

    if (publicUrl && (!token || token.length === 0)) {
      console.error(
        "Refusing to start remote daemon: --public-url requires a non-empty --token.",
      );
      process.exit(1);
    }

    const daemon = startDaemon({ port, dataDir, publicUrl, token, repoRoot, service, version });
    attachGracefulShutdown(daemon, () => null);

    if (publicUrl && token) {
      const cleanPublic = publicUrl.replace(/\/+$/, "");
      console.log(`\nShare with your peer:`);
      console.log(`  walkie join ${cleanPublic} --token ${token}\n`);
    }
    return;
  }

  if (command === "connect") {
    const peerUrl = positional[0] ?? flags.url;
    if (!peerUrl) {
      console.error("Usage: walkie connect <peer_url> [--token <token>] [--label <name>] [--port 6789]");
      process.exit(1);
    }

    const port = await resolveLocalPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const res = await fetch(`${baseUrl}/local/connect`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(await resolveControlHeaders(port)),
        },
        redirect: "error",
        body: JSON.stringify({
          peer_url: peerUrl,
          token: flags.token,
          label: flags.label,
        }),
      });
      console.log(await res.text());
      if (!res.ok) process.exit(1);
    } catch {
      console.error(`Could not reach local walkie daemon on ${baseUrl}.`);
      process.exit(1);
    }
    return;
  }

  if (command === "peers") {
    const port = await resolveLocalPort();
    const res = await fetch(`http://127.0.0.1:${port}/local/peers`, {
      headers: await resolveControlHeaders(port),
      redirect: "error",
    });
    console.log(await res.text());
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (command === "status") {
    const port = await resolveLocalPort();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/local/status`, {
        headers: await resolveControlHeaders(port),
        redirect: "error",
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) {
        console.log("Walkie daemon is offline.");
        return;
      }
      console.log(await res.text());
    } catch {
      console.log("Walkie daemon is offline.");
    }
    return;
  }

  if (command === "watch") {
    const threadId = flags.thread;
    if (!threadId) {
      console.error("Usage: walkie watch --thread <id> [--since <seq>] [--timeout 300] [--port <p>]");
      process.exitCode = 1;
      return;
    }
    const totalTimeout = Number(flags.timeout ?? "300");
    const suppliedSince = flags.since === undefined ? undefined : Number(flags.since);
    if (
      !Number.isInteger(totalTimeout) ||
      totalTimeout < 1 ||
      totalTimeout > 86_400 ||
      (suppliedSince !== undefined && (!Number.isSafeInteger(suppliedSince) || suppliedSince < 0))
    ) {
      console.error("Invalid --timeout or --since value.");
      process.exitCode = 1;
      return;
    }

    const port = await resolveLocalPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const authHeaders = await resolveControlHeaders(port);
    let sinceSeq = suppliedSince;
    if (sinceSeq === undefined) {
      try {
        const statusRes = await fetch(`${baseUrl}/local/status`, {
          headers: authHeaders,
          redirect: "error",
          signal: AbortSignal.timeout(1500),
        });
        if (!statusRes.ok) throw new Error("status request failed");
        const status = await statusRes.json() as {
          active_threads?: Array<{ thread_id: string; seq?: number }>;
        };
        const thread = status.active_threads?.find((item) => item.thread_id === threadId);
        if (!thread) {
          console.error(`Unknown thread "${threadId}".`);
          process.exitCode = 1;
          return;
        }
        sinceSeq = thread.seq ?? 0;
      } catch {
        console.log("Walkie daemon is offline.");
        process.exitCode = 1;
        return;
      }
    }

    const deadline = Date.now() + totalTimeout * 1000;
    while (Date.now() < deadline) {
      const remainingSec = Math.ceil((deadline - Date.now()) / 1000);
      const timeoutSec = Math.min(60, Math.max(1, remainingSec));
      const query = new URLSearchParams({
        thread_id: threadId,
        since_seq: String(sinceSeq),
        timeout_sec: String(timeoutSec),
      });
      try {
        const res = await fetch(`${baseUrl}/local/events?${query}`, {
          headers: authHeaders,
          redirect: "error",
          signal: AbortSignal.timeout((timeoutSec + 5) * 1000),
        });
        if (!res.ok) {
          console.error(await res.text());
          process.exitCode = 1;
          return;
        }
        const result = await res.json() as {
          events: Array<{
            seq: number;
            kind: string;
            direction?: string;
            delivery_status?: string;
            last_error?: string;
          }>;
          outbox_delivery?: Array<{
            status: string;
            last_error?: string | null;
          }>;
          latest_seq: number;
          thread_status: string;
          next_action: string;
        };
        sinceSeq = result.latest_seq;
        const failedEvent = result.events.find(
          (event) => event.delivery_status === "FAILED",
        );
        const failedState = result.outbox_delivery?.find((delivery) => delivery.status === "FAILED");
        if (failedEvent || failedState) {
          console.error(
            `Walkie delivery failed: ${failedEvent?.last_error ?? failedState?.last_error ?? "Unknown delivery error"}`,
          );
          process.exitCode = 1;
          return;
        }
        const peerMessage = result.events.some(
          (event) => event.kind === "message" && event.direction === "IN",
        );
        if (
          peerMessage ||
          result.next_action === "stop_resolved" ||
          result.next_action === "stop_needs_human" ||
          result.next_action === "peer_offline"
        ) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
      } catch {
        console.log("Walkie daemon is offline.");
        process.exitCode = 1;
        return;
      }
    }
    console.log(JSON.stringify({ thread_id: threadId, timed_out: true, latest_seq: sinceSeq }));
    return;
  }

  if (command === "mcp") {
    await startMcpServer();
    return;
  }

  if (command === "hook") {
    const port = flags.port === undefined ? await resolveLocalPort() : Number(flags.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Invalid port: expected integer from 1 to 65535");
    }
    const waitSec = flags["wait-sec"] !== undefined ? Number(flags["wait-sec"]) : undefined;
    await runClaudeHook(port, {
      dataDir: flags.port === undefined || flags["data-dir"] !== undefined ? effectiveDataDir : undefined,
      waitSec,
    });
    return;
  }

  if (command === "init") {
    const agentArg = flags.agent ?? "all";
    if (
      agentArg !== "copilot" &&
      agentArg !== "claude" &&
      agentArg !== "antigravity" &&
      agentArg !== "all"
    ) {
      console.error("--agent must be 'copilot', 'claude', 'antigravity', or 'all'");
      process.exit(1);
    }
    const targetDir = path.resolve(flags.dir ?? process.cwd());
    const initPort = Number(flags.port ?? 6789);
    runInit({
      targetDir,
      agent: agentArg,
      port: initPort,
      developer: flags.dev ?? "dev",
      service: flags.service ?? path.basename(targetDir),
    });
    return;
  }

  if (command === "send") {
    const port = await resolveLocalPort();
    const maxTurns =
      flags["max-turns"] !== undefined
        ? Number(flags["max-turns"])
        : envMaxTurns() ?? config.maxTurns;
    if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 50) {
      throw new Error("Invalid max_turns: expected integer from 1 to 50");
    }
    const payload = {
      peer: flags.peer,
      target_url: flags.to,
      repo_path: flags.repo ?? repoRoot,
      developer: flags.dev ?? "dev",
      service: flags.service ?? "local-service",
      model: flags.model ?? "cli-test",
      effort: flags.effort ?? "high",
      thread_id: flags.thread,
      topic: flags.topic ?? "debug-session",
      intent: flags.intent ?? "QUESTION",
      max_turns: maxTurns,
      body: {
        summary: flags.summary ?? "No summary provided",
        details: flags.details ?? "",
        claims: flags.proof
          ? [{ statement: flags.summary ?? "Claim", proof: flags.proof }]
          : [],
        ask: flags.ask ?? null,
      },
    };

    const res = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await resolveControlHeaders(port)),
      },
      redirect: "error",
      body: JSON.stringify(payload),
    });
    console.log(await res.text());
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (command === "inbox") {
    const port = await resolveLocalPort();
    const qs = new URLSearchParams({ status: flags.status ?? "pending" });
    if (flags.thread) qs.set("thread_id", flags.thread);
    if (flags.wait) qs.set("wait_sec", flags.wait);
    const res = await fetch(`http://127.0.0.1:${port}/local/inbox?${qs.toString()}`, {
      headers: await resolveControlHeaders(port),
      redirect: "error",
    });
    console.log(await res.text());
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (command === "outbox") {
    const port = await resolveLocalPort();
    const res = await fetch(`http://127.0.0.1:${port}/local/outbox`, {
      headers: await resolveControlHeaders(port),
      redirect: "error",
    });
    console.log(await res.text());
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (command === "retry") {
    const port = await resolveLocalPort();
    const res = await fetch(`http://127.0.0.1:${port}/local/retry`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await resolveControlHeaders(port)),
      },
      redirect: "error",
      body: JSON.stringify({ message_id: flags.id }),
    });
    console.log(await res.text());
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (command === "brief") {
    const last = flags.last === undefined ? undefined : Number(flags.last);
    if (last !== undefined && (!Number.isInteger(last) || last < 1 || last > 100)) {
      console.error("Invalid --last: expected integer from 1 to 100");
      process.exitCode = 1;
      return;
    }
    runBrief({
      repoRoot,
      copy: flags.copy === "true",
      noGit: flags["no-git"] === "true",
      threadId: flags.thread,
      last,
    });
    return;
  }

  console.log(`Usage:
  walkie host    [--port <p>] [--public-url https://...] [--token <secret>] [--service <svc>]
  walkie join    <peer_url> --token <secret> [--public-url https://...] [--port <p>] [--service <svc>]
  walkie status  [--port <p>]
  walkie watch   --thread <id> [--since <seq>] [--timeout 300] [--port <p>]
  walkie peers   [--port <p>]
  walkie init    [--dir <path>] [--agent copilot|claude|antigravity|all] [--port 6789] [--dev <name>] [--service <svc>]
  walkie daemon  [--port <p>] [--data-dir .walkie] [--public-url https://...] [--token <secret>]
  walkie connect <peer_url> [--token <secret>] [--label <name>]
  walkie mcp
  walkie hook    [--port <p>]
  walkie send    [--peer <name> | --to <url>] --topic <t> --intent <I> --summary <s> [--details <d>] [--thread <id>]
  walkie inbox   [--status pending|unread|all] [--thread <id>] [--wait <sec>]
  walkie outbox
  walkie retry   [--id <message_id>]
  walkie brief   [--repo-root <dir>] [--copy] [--no-git] [--thread <id>] [--last <n>]`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});