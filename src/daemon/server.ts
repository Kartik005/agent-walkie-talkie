import { LiveLogWatcher } from "./live.js";
import { checkFreshness, updateMemory } from "./memory.js";
import http from "node:http";
import { randomUUID } from "node:crypto";
import {
    DialsSchema,
    EnvelopeSchema,
    LocalSendRequestSchema,
    type Envelope,
} from "../protocol/schema.js";
import { scrubObject } from "../protocol/scrubber.js";
import { inspectGit } from "./git.js";
import { WalkieStore, type ThreadRecord } from "./store.js";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;

        req.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
                reject(new Error("Payload too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });

        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8");
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                reject(new Error("Invalid JSON body"));
            }
        });

        req.on("error", reject);
    });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload, null, 2));
}

function isLocalClient(req: http.IncomingMessage): boolean {
    // Reject proxied tunnel requests (ngrok / Cloudflare always set forwarding headers)
    if (req.headers["x-forwarded-for"] || req.headers["cf-connecting-ip"]) {
        return false;
    }
    const addr = req.socket.remoteAddress ?? "";
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export interface DaemonOptions {
    port: number;
    dataDir: string;
    publicUrl?: string;
}

export function startDaemon(opts: DaemonOptions): http.Server {
    const liveWatcher = new LiveLogWatcher();
    const store = new WalkieStore(opts.dataDir);
    store.startOutboxWorker();
    const callbackUrl = (opts.publicUrl ?? `http://127.0.0.1:${opts.port}`).replace(/\/+$/, "");

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);

        try {
            // 1. Health check
            if (req.method === "GET" && url.pathname === "/health") {
                return sendJson(res, 200, { ok: true, port: opts.port, data_dir: opts.dataDir });
            }

            // 2. Peer-to-peer async receiver (safe to expose via LAN or ngrok)
            if (req.method === "POST" && url.pathname === "/message") {
                const raw = await readJsonBody(req);
                const parsed = EnvelopeSchema.safeParse(raw);
                if (!parsed.success) {
                    return sendJson(res, 400, { error: "Invalid envelope", issues: parsed.error.issues });
                }

                const { duplicate } = store.receiveIncoming(parsed.data);
                console.log(
                    `[IN] ${duplicate ? "(duplicate) " : ""}${parsed.data.thread_id} turn ${parsed.data.turn}/${parsed.data.max_turns} [${parsed.data.intent}] from ${parsed.data.sender.agent_id}`
                );
                return sendJson(res, 202, {
                    accepted: true,
                    duplicate,
                    message_id: parsed.data.message_id,
                });
            }

            // --- Local-only control plane (blocked over tunnels) ---
            if (url.pathname.startsWith("/local/") && !isLocalClient(req)) {
                return sendJson(res, 403, { error: "Local control endpoints are loopback-only" });
            }

            // 3. Queue an outgoing message
            if (req.method === "POST" && url.pathname === "/local/send") {
                const raw = await readJsonBody(req);
                const parsed = LocalSendRequestSchema.safeParse(raw);
                if (!parsed.success) {
                    return sendJson(res, 400, { error: "Invalid send request", issues: parsed.error.issues });
                }

                const input = parsed.data;
                const threadId = input.thread_id ?? `thr_${randomUUID().slice(0, 8)}`;
                const existingThread = store.getThread(threadId);

                const targetUrl = input.target_url ?? existingThread?.peer_url;
                if (!targetUrl) {
                    return sendJson(res, 400, {
                        error: "Missing target_url (provide it on new threads or reply to a peer with callback_url)",
                    });
                }

                const thread: ThreadRecord = existingThread ?? {
                    thread_id: threadId,
                    topic: input.topic,
                    peer_url: targetUrl,
                    turn: 0,
                    max_turns: input.max_turns,
                    status: "OPEN",
                    updated_at: new Date().toISOString(),
                };

                const nextTurn = thread.turn + 1;

                // Hard circuit breaker on max_turns
                if (
                    nextTurn > thread.max_turns &&
                    input.intent !== "NEEDS_HUMAN" &&
                    input.intent !== "CONFIRM_RESOLVE"
                ) {
                    thread.status = "NEEDS_HUMAN";
                    store.saveThread(thread);
                    return sendJson(res, 409, {
                        error: `Circuit breaker tripped: thread ${threadId} reached max_turns (${thread.max_turns}). Summarize findings and escalate with NEEDS_HUMAN.`,
                        thread,
                    });
                }

                // Enforce two-way resolution
                const repoPath = input.repo_path ?? process.cwd();
                const git = inspectGit(repoPath);
                const agentId = `${input.developer}@${input.service}:${git.branch}`;

                if (input.intent === "CONFIRM_RESOLVE") {
                    if (thread.status !== "PROPOSED_RESOLVE" || thread.proposed_by === agentId) {
                        return sendJson(res, 409, {
                            error: "Two-way resolve required: you can only send CONFIRM_RESOLVE after the peer sends PROPOSE_RESOLVE.",
                            thread,
                        });
                    }
                }

                // Scrub secrets before saving to outbox or sending over the wire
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
                        service: input.service,
                        branch: git.branch,
                        model: input.model,
                        effort: input.effort,
                        git_sha: git.git_sha,
                        dirty_files: git.dirty_files,
                        dials: DialsSchema.parse(input.dials ?? {}),
                        callback_url: callbackUrl,
                    },
                    freshness: input.freshness ?? { mode: "fresh_read", files_checked: [] },
                    body: safeBody,
                };

                store.queueOutgoing(targetUrl, envelope, thread);
                console.log(
                    `[OUT] ${threadId} turn ${nextTurn}/${thread.max_turns} [${input.intent}] -> ${targetUrl} (redacted: ${redactionCount})`
                );

                return sendJson(res, 202, {
                    queued: true,
                    message_id: envelope.message_id,
                    thread_id: threadId,
                    turn: nextTurn,
                    redactions: redactionCount,
                });
            }

            // 4a. Read-only inbox summary for hooks (does NOT flip UNREAD -> CLAIMED)
            if (req.method === "GET" && url.pathname === "/local/inbox/summary") {
                return sendJson(res, 200, store.peekPendingSummary());
            }

            // 4. Read inbox (UNREAD -> CLAIMED for pending/unread; read-only for all)
            if (req.method === "GET" && url.pathname === "/local/inbox") {
                const statusParam = (url.searchParams.get("status") ?? "pending") as
                    | "pending"
                    | "unread"
                    | "all";
                const threadId = url.searchParams.get("thread_id") ?? undefined;
                const limitParam = url.searchParams.get("limit");
                const limit = limitParam ? Number(limitParam) : undefined;
                const messages = store.readInbox({ status: statusParam, threadId, limit });
                return sendJson(res, 200, { count: messages.length, messages });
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
            // 7. Check Git freshness & lazy catch-up diff for a repo/worktree
            if (req.method === "POST" && url.pathname === "/local/freshness") {
                const raw = (await readJsonBody(req)) as { repo_path?: string };
                const repoPath = raw.repo_path ?? process.cwd();
                return sendJson(res, 200, checkFreshness(repoPath));
            }

            // 8. Update per-repo .walkie/ memory stamped with current Git SHA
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
                const result = updateMemory(
                    raw.repo_path ?? process.cwd(),
                    raw.target,
                    raw.content,
                    raw.related_files ?? []
                );

                return sendJson(res, 200, { saved: true, ...result });
            }

            // 9. Start live log watcher for a correlation_id ("3, 2, 1, Fire")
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

            // 10. Collect scrubbed log lines captured for a correlation_id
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
            return sendJson(res, 400, { error: msg });
        }
    });

    server.on("close", () => {
        store.stopOutboxWorker();
        liveWatcher.stopAll();
    });
    server.listen(opts.port, () => {
        console.log(`Walkie daemon listening on http://127.0.0.1:${opts.port} (data: ${opts.dataDir})`);
    });

    return server;
}