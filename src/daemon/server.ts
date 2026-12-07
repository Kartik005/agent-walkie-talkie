import { EventEmitter } from "node:events";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  ensureLocalSecret,
  hasValidRemoteAuth,
  isLocalClient,
  validateLocalControl,
  validatePublicUrl,
} from "./auth.js";
import { LiveLogWatcher } from "./live.js";
import { checkFreshness, MemoryError, updateMemory } from "./memory.js";
import {
  EnvelopeSchema,
  HandshakeRequestSchema,
  LocalConnectRequestSchema,
  LocalSendRequestSchema,
  TURN_CAP_EXEMPT_INTENTS,
  type Envelope,
} from "../protocol/schema.js";
import { scrubObject } from "../protocol/scrubber.js";
import { loadConfig } from "../config.js";
import { inspectGit } from "./git.js";
import { discoverLocalPeers, registerLocalPeer, unregisterLocalPeer } from "./registry.js";
import { WalkieStore, type ThreadRecord } from "./store.js";

const MAX_BODY_BYTES = 64 * 1024; // 64 KB
const MAX_WAIT_SEC = 25;

interface ConnectedPeer {
  url: string;
  token?: string;
  label: string;
  connected_at: string;
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

export { hasValidRemoteAuth };

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;

    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(
          new Error(`Payload too large (max ${MAX_BODY_BYTES} bytes)`),
          { statusCode: 413 },
        ));
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });

    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload, null, 2));
}

export interface DaemonOptions {
  port: number;
  dataDir: string;
  publicUrl?: string;
  token?: string;
  repoRoot?: string;
  service?: string;
  version?: string;
  host?: string;
}

export interface DaemonHandle {
  server: http.Server;
  port: number;
  service: string;
  localSecret: string;
  setPublicUrl: (url: string) => void;
  registerPeer: (peer: { url: string; token?: string; label?: string }) => void;
  close: () => Promise<void>;
}

export function startDaemon(opts: DaemonOptions): DaemonHandle {
  if (opts.publicUrl?.trim() && !opts.token?.trim()) {
    throw new Error("Refusing to start remote daemon: --public-url requires a non-empty --token.");
  }
  const localSecret = ensureLocalSecret(opts.dataDir);
  const liveWatcher = new LiveLogWatcher();
  const inboxEvents = new EventEmitter();
  const connectedPeers = new Map<string, ConnectedPeer>();

  const repoRoot = path.resolve(opts.repoRoot ?? process.cwd());
  const serviceName = opts.service?.trim() || path.basename(repoRoot) || "local-service";
  const version = opts.version ?? "0.1.0";
  const bindHost = opts.host ?? "127.0.0.1";

  let sessionToken = opts.token?.trim() || undefined;
  let publicUrl = opts.publicUrl?.trim() ? validatePublicUrl(opts.publicUrl) : undefined;
  const getCallbackUrl = () => publicUrl ?? `http://127.0.0.1:${opts.port}`;

  const registerPeer = (peer: { url: string; token?: string; label?: string }) => {
    const normalized = normalizeUrl(peer.url);
    const label = peer.label?.trim() || new URL(normalized).host;
    connectedPeers.set(normalized, {
      url: normalized,
      token: peer.token,
      label,
      connected_at: new Date().toISOString(),
    });
  };

  const store = new WalkieStore(opts.dataDir, {
    tokenResolver: (targetUrl) => {
      const normalized = normalizeUrl(targetUrl);
      const peer = connectedPeers.get(normalized);
      return peer?.token;
    },
  });
  store.onThreadEvent((threadId, event) => inboxEvents.emit("thread-event", threadId, event));
  store.startOutboxWorker();

  async function listAvailablePeers() {
    const remote = Array.from(connectedPeers.values()).map((p) => ({
      peer_name: p.label,
      mode: isLoopbackUrl(p.url) ? ("local" as const) : ("remote" as const),
      url: p.url,
      connected_at: p.connected_at,
    }));

    const local = await discoverLocalPeers(opts.port);
    const seenUrls = new Set(remote.map((r) => r.url));
    const siblings = local
      .map((p) => ({
        peer_name: p.peer_name,
        mode: "local" as const,
        url: `http://127.0.0.1:${p.port}`,
        connected_at: p.updated_at,
      }))
      .filter((p) => !seenUrls.has(p.url));

    const peers = [...remote, ...siblings];
    const nameCounts = new Map<string, number>();
    for (const peer of peers) {
      const key = peer.peer_name.toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    return peers.map((peer) => {
      const originalPeerName = peer.peer_name;
      return {
        ...peer,
        original_peer_name: originalPeerName,
        peer_name:
          (nameCounts.get(originalPeerName.toLowerCase()) ?? 0) > 1
            ? `${originalPeerName}@${new URL(peer.url).host}`
            : originalPeerName,
      };
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);

    try {
      const forwardedProto = Array.isArray(req.headers["x-forwarded-proto"])
        ? req.headers["x-forwarded-proto"][0]
        : req.headers["x-forwarded-proto"];
      if (publicUrl?.startsWith("https://") && forwardedProto?.trim().toLowerCase() === "http") {
        return sendJson(res, 403, { error: "Plain HTTP is rejected for HTTPS public endpoints" });
      }

      // 1. Health check (used by walkie mcp for version/config/repo drift checks)
      if (req.method === "GET" && url.pathname === "/health") {
        if (!isLocalClient(req)) {
          return sendJson(res, 200, { ok: true, app: "agent-walkie", version });
        }
        return sendJson(res, 200, {
          ok: true,
          app: "agent-walkie",
          version,
          service: serviceName,
          port: opts.port,
          data_dir: opts.dataDir,
          repo_root: repoRoot,
          public_url: publicUrl ?? null,
          has_token: Boolean(sessionToken),
        });
      }

      // 1b. Graceful loopback-only shutdown
      if (req.method === "POST" && url.pathname === "/_shutdown") {
        const authCheck = validateLocalControl(req, localSecret, opts.port);
        if (!authCheck.ok) {
          return sendJson(res, authCheck.status, { error: authCheck.error });
        }
        sendJson(res, 200, { shutting_down: true });
        setImmediate(() => {
          server.close(() => process.exit(0));
        });
        return;
      }

      // 1c. Mutual peer handshake (called by `walkie join`)
      if (req.method === "POST" && url.pathname === "/handshake") {
        if (!isLocalClient(req) || Boolean(publicUrl)) {
          const headerToken = String(req.headers["x-walkie-token"] ?? "");
          if (!hasValidRemoteAuth(sessionToken, headerToken)) {
            return sendJson(res, 401, { error: "Unauthorized: invalid or missing X-Walkie-Token" });
          }
        }

        const raw = await readJsonBody(req);
        const parsed = HandshakeRequestSchema.safeParse(raw);
        if (!parsed.success) {
          return sendJson(res, 400, { error: "Invalid handshake payload", issues: parsed.error.issues });
        }

        registerPeer({
          url: parsed.data.public_url,
          token: parsed.data.token,
          label: parsed.data.peer_name,
        });

        console.log(`\nConnected to ${parsed.data.peer_name}. Run /walkie in your agent.\n`);
        return sendJson(res, 200, {
          ok: true,
          peer_name: serviceName,
        });
      }

      // 2. Peer-to-peer async receiver
      if (req.method === "POST" && url.pathname === "/message") {
        if (!isLocalClient(req) || Boolean(publicUrl)) {
          const headerToken = String(req.headers["x-walkie-token"] ?? "");
          if (!hasValidRemoteAuth(sessionToken, headerToken)) {
            return sendJson(res, 401, { error: "Unauthorized: invalid or missing X-Walkie-Token" });
          }
        }

        const raw = await readJsonBody(req);
        const parsed = EnvelopeSchema.safeParse(raw);
        if (!parsed.success) {
          return sendJson(res, 400, { error: "Invalid envelope", issues: parsed.error.issues });
        }

        const rawCallback = parsed.data.sender.callback_url
          ? normalizeUrl(parsed.data.sender.callback_url)
          : undefined;
        let authenticatedPeerUrl: string | undefined;
        if (rawCallback && connectedPeers.has(rawCallback)) {
          authenticatedPeerUrl = rawCallback;
        } else if (isLocalClient(req) && !publicUrl && rawCallback && isLoopbackUrl(rawCallback)) {
          authenticatedPeerUrl = rawCallback;
        } else if (connectedPeers.size === 1) {
          authenticatedPeerUrl = Array.from(connectedPeers.keys())[0];
        }

        const { duplicate } = store.receiveIncoming(parsed.data, authenticatedPeerUrl);
        if (!duplicate) {
          inboxEvents.emit("incoming", parsed.data.thread_id);
        }
        console.log(
          `[IN] ${duplicate ? "(duplicate) " : ""}${parsed.data.thread_id} turn ${parsed.data.turn}/${parsed.data.max_turns} [${parsed.data.intent}] from ${parsed.data.sender.agent_id}`,
        );
        return sendJson(res, 202, {
          accepted: true,
          duplicate,
          message_id: parsed.data.message_id,
        });
      }

      // --- Local-only control plane (blocked over tunnels) ---
      if (url.pathname.startsWith("/local/")) {
        const authCheck = validateLocalControl(req, localSecret, opts.port);
        if (!authCheck.ok) {
          return sendJson(res, authCheck.status, { error: authCheck.error });
        }
      }

      // 2a. Agent-safe status summary (logical peer names only; zero tokens or remote URLs)
      if (req.method === "GET" && url.pathname === "/local/status") {
        const allPeers = await listAvailablePeers();
        const connectedUrls = new Set(allPeers.map((peer) => normalizeUrl(peer.url)));
        const threads = store.listThreads().map(({ peer_url, ...rest }) => ({
          ...rest,
          peer_online: peer_url ? connectedUrls.has(normalizeUrl(peer_url)) : false,
        }));
        return sendJson(res, 200, {
          ok: true,
          service: serviceName,
          port: opts.port,
          repo_root: repoRoot,
          hosted_remote: Boolean(publicUrl),
          connected: allPeers.length > 0,
          peers: allPeers.map(({ peer_name, mode, connected_at }) => ({
            peer_name,
            mode,
            connected_at,
          })),
          pending_inbox: store.peekPendingSummary(),
          active_threads: threads,
          outbox_delivery: store.listOutbox()
            .filter((item) => item.status === "PENDING" || item.status === "RETRYING" || item.status === "FAILED")
            .map(({ envelope, status, attempts, last_error }) => ({
              thread_id: envelope.thread_id,
              message_id: envelope.message_id,
              status,
              attempts,
              last_error: last_error ?? null,
            })),
        });
      }

      // 2b. Runtime peer binding (`walkie connect`)
      if (req.method === "POST" && url.pathname === "/local/connect") {
        const raw = await readJsonBody(req);
        const parsed = LocalConnectRequestSchema.safeParse(raw);
        if (!parsed.success) {
          return sendJson(res, 400, { error: "Invalid connect request", issues: parsed.error.issues });
        }

        const peerUrl = normalizeUrl(parsed.data.peer_url);
        if (!isLoopbackUrl(peerUrl) && !publicUrl) {
          return sendJson(res, 400, {
            error:
              "Cannot connect to a remote peer without --public-url on your own daemon. Use `walkie join <url> --token <token>` instead.",
          });
        }

        registerPeer({
          url: peerUrl,
          token: parsed.data.token,
          label: parsed.data.label,
        });

        if (parsed.data.token && !sessionToken) {
          sessionToken = parsed.data.token;
        }

        const stored = connectedPeers.get(peerUrl)!;
        console.log(`[PEER] Connected ${stored.label} (${peerUrl})`);
        return sendJson(res, 200, {
          connected: true,
          peer_name: stored.label,
          has_token: Boolean(stored.token),
          callback_url: getCallbackUrl(),
        });
      }

      // 2c. List runtime connected peers (never exposes raw tokens)
      if (req.method === "GET" && url.pathname === "/local/peers") {
        const allPeers = await listAvailablePeers();
        return sendJson(res, 200, {
          count: allPeers.length,
          peers: allPeers.map(({ peer_name, mode, connected_at }) => ({
            peer_name,
            mode,
            connected_at,
          })),
        });
      }

      // 3. Queue an outgoing message
      if (req.method === "POST" && url.pathname === "/local/send") {
        const raw = await readJsonBody(req);
        const parsed = LocalSendRequestSchema.safeParse(raw);
        if (!parsed.success) {
          return sendJson(res, 400, { error: "Invalid send request", issues: parsed.error.issues });
        }

        const input = parsed.data;
        let existingThread: ThreadRecord | null = null;
        if (input.thread_id) {
          existingThread = store.getThread(input.thread_id);
          if (!existingThread) {
            const active = store.listThreads().map((t) => ({
              thread_id: t.thread_id,
              status: t.status,
              turn: t.turn,
              max_turns: t.max_turns,
            }));
            return sendJson(res, 404, {
              error: `Unknown thread_id "${input.thread_id}". Do not invent thread IDs; omit thread_id only when starting a brand-new session.`,
              active_count: active.length,
              active_threads: active,
            });
          }
        }

        const threadId = input.thread_id ?? `thr_${randomUUID().slice(0, 8)}`;
        const allPeers = await listAvailablePeers();
        let resolvedUrl: string | undefined;

        if (input.peer) {
          const wanted = input.peer.trim().toLowerCase();
          const matches = allPeers.filter(
            (p) =>
              p.peer_name.toLowerCase() === wanted ||
              p.original_peer_name.toLowerCase() === wanted,
          );
          if (matches.length > 1) {
            return sendJson(res, 409, {
              error: `Peer name "${input.peer}" is ambiguous. Use one of the disambiguated names.`,
              available_peers: allPeers.map((p) => ({ peer_name: p.peer_name, mode: p.mode })),
            });
          }
          const matched = matches[0];
          if (!matched) {
            return sendJson(res, 404, {
              error: `Unknown peer "${input.peer}". Check walkie_status for available peers.`,
              available_peers: allPeers.map((p) => ({ peer_name: p.peer_name, mode: p.mode })),
            });
          }
          resolvedUrl = matched.url;
        } else if (input.target_url) {
          resolvedUrl = normalizeUrl(input.target_url);
        } else if (existingThread?.peer_url) {
          resolvedUrl = normalizeUrl(existingThread.peer_url);
        } else if (allPeers.length === 1) {
          resolvedUrl = allPeers[0].url;
        }

        if (!resolvedUrl) {
          return sendJson(res, 400, {
            error:
              allPeers.length === 0
                ? "No peers connected. Run `walkie host` or `walkie join <url> --token <token>` in your terminal first."
                : "Multiple peers available. Specify `peer` (logical peer name from walkie_status).",
            available_peers: allPeers.map((p) => ({ peer_name: p.peer_name, mode: p.mode })),
          });
        }

        // SSRF guard: non-localhost targets must be registered via handshake/connect
        const isAllowedTarget =
          isLoopbackUrl(resolvedUrl) ||
          connectedPeers.has(resolvedUrl);

        if (!isAllowedTarget) {
          return sendJson(res, 403, {
            error: `Target "${resolvedUrl}" is not a connected peer. Connect in your terminal via \`walkie join\` first.`,
          });
        }

        const thread: ThreadRecord = existingThread ?? {
          thread_id: threadId,
          topic: input.topic,
          peer_url: resolvedUrl,
          turn: 0,
          max_turns: input.max_turns,
          status: "OPEN",
          updated_at: new Date().toISOString(),
        };

        const nextTurn = thread.turn + 1;

        if (nextTurn > thread.max_turns && !TURN_CAP_EXEMPT_INTENTS.has(input.intent)) {
          thread.status = "NEEDS_HUMAN";
          store.saveThread(thread);
          return sendJson(res, 409, {
            error: `Circuit breaker tripped: thread ${threadId} reached max_turns (${thread.max_turns}). Summarize findings and escalate with NEEDS_HUMAN.`,
            thread: {
              thread_id: thread.thread_id,
              status: thread.status,
              turn: thread.turn,
              max_turns: thread.max_turns,
            },
          });
        }

        const repoPath = path.resolve(input.repo_path ?? repoRoot);
        const git = inspectGit(repoPath);
        const effectiveService =
          input.service === "local-service" ? serviceName : input.service;
        const agentId = `${input.developer}@${effectiveService}:${git.branch}`;

        if (input.intent === "CONFIRM_RESOLVE") {
          if (thread.status !== "PROPOSED_RESOLVE" || thread.proposed_by === agentId) {
            return sendJson(res, 409, {
              error:
                "Two-way resolve required: you can only send CONFIRM_RESOLVE after the peer sends PROPOSE_RESOLVE.",
              thread,
            });
          }
        }

        const { scrubbed: safeBody, redactionCount } = scrubObject(input.body);

        const envelope: Envelope = {
          protocol: "walkie/1.0",
          message_id: `msg_${randomUUID().slice(0, 12)}`,
          thread_id: threadId,
          topic: thread.topic,
          timestamp: new Date().toISOString(),
          turn: nextTurn,
          max_turns: thread.max_turns,
          intent: input.intent,
          sender: {
            agent_id: agentId,
            service: effectiveService,
            branch: git.branch,
            model: input.model,
            effort: input.effort,
            git_sha: git.git_sha,
            dirty_files: git.dirty_files,
            callback_url: getCallbackUrl(),
          },
          freshness: input.freshness ?? { mode: "fresh_read", files_checked: [] },
          body: safeBody,
        };

        store.queueOutgoing(resolvedUrl, envelope, thread);
        console.log(
          `[OUT] ${threadId} turn ${nextTurn}/${thread.max_turns} [${input.intent}] -> ${resolvedUrl} (redacted: ${redactionCount})`,
        );

        return sendJson(res, 202, {
          queued: true,
          message_id: envelope.message_id,
          thread_id: threadId,
          turn: nextTurn,
          redactions: redactionCount,
        });
      }

      // 4a. Read-only inbox summary for hooks
      if (req.method === "GET" && url.pathname === "/local/inbox/summary") {
        return sendJson(res, 200, {
          local_peer_name: serviceName,
          ...store.peekPendingSummary(),
        });
      }

      // 4b. Sequence-based event stream used by zero-token wait clients
      if (req.method === "GET" && url.pathname === "/local/events") {
        const threadId = url.searchParams.get("thread_id");
        const rawSince = url.searchParams.get("since_seq") ?? "0";
        const rawTimeout = url.searchParams.get("timeout_sec") ?? "30";
        const sinceSeq = Number(rawSince);
        const timeoutSec = Number(rawTimeout);
        if (!threadId || !Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
          return sendJson(res, 400, { error: "thread_id and non-negative integer since_seq are required" });
        }
        if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 60) {
          return sendJson(res, 400, { error: "timeout_sec must be an integer from 1 to 60" });
        }
        let thread = store.getThread(threadId);
        if (!thread) return sendJson(res, 404, { error: `Unknown thread_id "${threadId}"` });
        const peerIsAvailable = async (threadRecord: ThreadRecord) => {
          const peerUrl = threadRecord.peer_url;
          if (!peerUrl) return false;
          return (await listAvailablePeers()).some(
            (peer) => normalizeUrl(peer.url) === normalizeUrl(peerUrl),
          );
        };

        const hasNewEvents = () => (thread?.seq ?? 0) > sinceSeq;
        const terminal = () => thread?.status === "RESOLVED" || thread?.status === "NEEDS_HUMAN";
        const peerOnline = terminal() || hasNewEvents() ? true : await peerIsAvailable(thread);
        if (!hasNewEvents() && !terminal() && peerOnline) {
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              unsubscribe();
              res.off("close", onClose);
              resolve();
            };
            const onEvent = (changedThreadId: string) => {
              if (changedThreadId === threadId) finish();
            };
            const unsubscribe = store.onThreadEvent(onEvent);
            const timer = setTimeout(finish, timeoutSec * 1000);
            const onClose = () => finish();
            res.on("close", onClose);
            thread = store.getThread(threadId);
            if (hasNewEvents() || terminal()) finish();
          });
        }
        if (res.writableEnded || res.destroyed) return;
        const currentThread = store.getThread(threadId);
        if (!currentThread) return sendJson(res, 404, { error: `Unknown thread_id "${threadId}"` });
        const events = store.getThreadEvents(threadId, sinceSeq);
        const peerStillOnline =
          currentThread.status === "RESOLVED" || currentThread.status === "NEEDS_HUMAN"
            ? true
            : await peerIsAvailable(currentThread);
        const outboxDelivery = store.listOutbox()
          .filter((item) =>
            item.envelope.thread_id === threadId &&
            (item.status === "PENDING" || item.status === "RETRYING" || item.status === "FAILED"),
          )
          .map(({ envelope, status, attempts, last_error }) => ({
            thread_id: envelope.thread_id,
            message_id: envelope.message_id,
            status,
            attempts,
            last_error: last_error ?? null,
          }));
        const nextAction =
          currentThread.status === "RESOLVED"
            ? "stop_resolved"
            : currentThread.status === "NEEDS_HUMAN"
              ? "stop_needs_human"
              : peerStillOnline
                ? "wait"
                : "peer_offline";
        return sendJson(res, 200, {
          events,
          outbox_delivery: outboxDelivery,
          latest_seq: currentThread.seq ?? 0,
          thread_status: currentThread.status,
          next_action: nextAction,
        });
      }

      // 4. Read inbox (supports event-driven wait_sec up to 25s + thread history/summary)
      if (req.method === "GET" && url.pathname === "/local/inbox") {
        const statusParam = (url.searchParams.get("status") ?? "pending") as
          | "pending"
          | "unread"
          | "all";
        const threadId = url.searchParams.get("thread_id") ?? undefined;
        const limitParam = url.searchParams.get("limit");
        const limit = limitParam ? Number(limitParam) : undefined;
        const rawWait = Number(url.searchParams.get("wait_sec") ?? "0");
        const waitSec = Number.isFinite(rawWait)
          ? Math.max(0, Math.min(MAX_WAIT_SEC, Math.floor(rawWait)))
          : 0;

        if (threadId && !store.getThread(threadId)) {
          return sendJson(res, 404, {
            error: `Unknown thread_id "${threadId}". Do not invent thread IDs.`,
            active_threads: store.listThreads().map((t) => ({
              thread_id: t.thread_id,
              status: t.status,
              turn: t.turn,
              max_turns: t.max_turns,
            })),
          });
        }

        let messages = store.readInbox({ status: statusParam, threadId, limit });
        let timedOut = false;

        if (messages.length === 0 && waitSec > 0 && statusParam !== "all") {
          await new Promise<void>((resolve) => {
            const onIncoming = (incomingThreadId: string) => {
              if (!threadId || incomingThreadId === threadId) {
                cleanup();
                resolve();
              }
            };
            const timer = setTimeout(() => {
              timedOut = true;
              cleanup();
              resolve();
            }, waitSec * 1000);
            const onClose = () => {
              cleanup();
              resolve();
            };
            const cleanup = () => {
              clearTimeout(timer);
              inboxEvents.off("incoming", onIncoming);
              req.off("close", onClose);
            };
            inboxEvents.on("incoming", onIncoming);
            req.on("close", onClose);
          });

          if (!res.writableEnded) {
            messages = store.readInbox({ status: statusParam, threadId, limit });
            if (messages.length > 0) timedOut = false;
          }
        }

        if (res.writableEnded) return;

        const payload: Record<string, unknown> = {
          count: messages.length,
          timed_out: timedOut,
          messages,
          outbox_delivery: store.listOutbox()
            .filter((item) =>
              (item.status === "PENDING" || item.status === "RETRYING" || item.status === "FAILED") &&
              (!threadId || item.envelope.thread_id === threadId),
            )
            .map(({ envelope, status, attempts, last_error }) => ({
              thread_id: envelope.thread_id,
              message_id: envelope.message_id,
              status,
              attempts,
              last_error: last_error ?? null,
            })),
        };
        if (threadId) {
          payload.thread_history = store.getThreadHistory(threadId, 10);
          payload.thread_status = store.getThread(threadId)?.status;
        } else {
          payload.threads = store.listThreads().map(({ peer_url: _omit, ...rest }) => rest);
        }
        return sendJson(res, 200, payload);
      }

      // 5. Inspect outbox
      if (req.method === "GET" && url.pathname === "/local/outbox") {
        const items = store.listOutbox();
        return sendJson(res, 200, { count: items.length, items });
      }

      // 6. Manual rescue retry for FAILED messages
      if (req.method === "POST" && url.pathname === "/local/retry") {
        const raw = (await readJsonBody(req)) as { message_id?: string };
        const retried = store.retryFailed(raw.message_id);
        return sendJson(res, 200, { retried });
      }

      // 7. Check Git freshness
      if (req.method === "POST" && url.pathname === "/local/freshness") {
        const raw = (await readJsonBody(req)) as { repo_path?: string };
        const repoPath = raw.repo_path ?? repoRoot;
        const memoryMode = loadConfig({ repoRoot, dataDir: opts.dataDir }).memoryMode;
        return sendJson(res, 200, checkFreshness(opts.dataDir, repoPath, { memoryMode }));
      }

      // 8. Update per-repo .walkie/ memory
      if (req.method === "POST" && url.pathname === "/local/memory") {
        const raw = (await readJsonBody(req)) as {
          repo_path?: string;
          target?: "service-card" | "lessons";
          content?: string;
          related_files?: string[];
        };
        if (raw.target !== "service-card" && raw.target !== "lessons") {
          return sendJson(res, 400, { error: "target must be 'service-card' or 'lessons'" });
        }
        if (!raw.content?.trim()) {
          return sendJson(res, 400, { error: "content is required" });
        }
        const memoryMode = loadConfig({ repoRoot, dataDir: opts.dataDir }).memoryMode;
        const result = updateMemory(
          opts.dataDir,
          raw.repo_path ?? repoRoot,
          {
            target: raw.target,
            content: raw.content,
            related_files: raw.related_files,
          },
          { memoryMode },
        );

        return sendJson(res, 200, { saved: true, ...result });
      }

      // 9. Start live log watcher
      if (req.method === "POST" && url.pathname === "/local/live/watch") {
        const raw = (await readJsonBody(req)) as {
          correlation_id?: string;
          log_path?: string;
          timeout_sec?: number;
        };
        if (!raw.correlation_id?.trim() || !raw.log_path?.trim()) {
          return sendJson(res, 400, { error: "correlation_id and log_path are required" });
        }
        const snapshot = liveWatcher.startWatch({
          correlationId: raw.correlation_id.trim(),
          logPath: raw.log_path.trim(),
          timeoutSec: raw.timeout_sec,
        });
        console.log(`[LIVE] Watching ${snapshot.log_path} for "${snapshot.correlation_id}"`);
        return sendJson(res, 200, snapshot);
      }

      // 10. Collect scrubbed log lines
      if (req.method === "GET" && url.pathname === "/local/live/capture") {
        const correlationId = url.searchParams.get("correlation_id");
        if (!correlationId) {
          return sendJson(res, 400, { error: "correlation_id query param is required" });
        }
        const stop = url.searchParams.get("stop") === "true";
        const snapshot = liveWatcher.capture(correlationId, stop);
        if (!snapshot) {
          return sendJson(res, 404, { error: `No live watch found for correlation_id=${correlationId}` });
        }
        return sendJson(res, 200, snapshot);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Internal server error";
      const statusCode = (err as { statusCode?: number })?.statusCode;
      return sendJson(res, statusCode ?? (err instanceof MemoryError ? err.statusCode : 500), {
        error: msg,
        ...(err instanceof MemoryError ? { code: err.code } : {}),
      });
    }
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`[ERROR] Port ${opts.port} is already in use.`);
      process.exit(1);
    }
    console.error(`[ERROR] Daemon server error: ${err.message}`);
  });

  server.on("close", () => {
    store.stopOutboxWorker();
    liveWatcher.stopAll();
    unregisterLocalPeer(opts.port);
  });

  server.listen(opts.port, bindHost, () => {
    registerLocalPeer({
      peer_name: serviceName,
      port: opts.port,
      repo_root: repoRoot,
      data_dir: path.resolve(opts.dataDir),
      pid: process.pid,
    });
    console.log(
      `Walkie daemon (${serviceName}) listening on http://${bindHost}:${opts.port} (data: ${opts.dataDir}${sessionToken ? ", auth: token" : ""})`,
    );
  });

  return {
    server,
    port: opts.port,
    service: serviceName,
    localSecret,
    setPublicUrl: (nextUrl: string) => {
      publicUrl = validatePublicUrl(nextUrl);
    },
    registerPeer,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}