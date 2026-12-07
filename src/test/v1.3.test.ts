import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import http from "node:http";
import { startDaemon } from "../daemon/server.js";
import { findFreePort } from "../daemon/registry.js";
import { inspectGit } from "../daemon/git.js";
import { WalkieStore } from "../daemon/store.js";
import { EnvelopeSchema } from "../protocol/schema.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, updatePollingBudgetHint } from "../mcp/server.js";
import { runInit } from "../adapters/init.js";

const previousRegistryDir = process.env.WALKIE_REGISTRY_DIR;
const testRegistryDir = mkdtempSync(path.join(tmpdir(), "walkie-registry-v13-"));
process.env.WALKIE_REGISTRY_DIR = testRegistryDir;
after(() => {
  if (previousRegistryDir === undefined) delete process.env.WALKIE_REGISTRY_DIR;
  else process.env.WALKIE_REGISTRY_DIR = previousRegistryDir;
  rmSync(testRegistryDir, { recursive: true, force: true });
});

function useRegistryDir(repo: string): void {
  process.env.WALKIE_REGISTRY_DIR = path.join(repo, ".registry");
}

function waitListening(server: http.Server): Promise<void> {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
}

async function getJson<T>(url: string, localSecret?: string): Promise<T> {
  const response = await fetch(url, localSecret ? { headers: { "x-walkie-local-secret": localSecret } } : undefined);
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text) as T;
}

async function send(
  baseUrl: string,
  input: {
    repo: string;
    developer: string;
    service: string;
    intent: "INTRO" | "PROPOSE_RESOLVE" | "CONFIRM_RESOLVE" | "NEEDS_HUMAN";
    localSecret: string;
    thread_id?: string;
    target_url?: string;
  },
): Promise<{ thread_id: string }> {
  const response = await fetch(`${baseUrl}/local/send`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-walkie-local-secret": input.localSecret,
    },
    body: JSON.stringify({
      repo_path: input.repo,
      developer: input.developer,
      service: input.service,
      model: "e2e-test",
      target_url: input.target_url,
      thread_id: input.thread_id,
      topic: "slice-1-e2e",
      intent: input.intent,
      max_turns: 8,
      body: { summary: input.intent, details: "", claims: [], ask: null },
    }),
  });
  const text = await response.text();
  assert.equal(response.status, 202, text);
  return JSON.parse(text) as { thread_id: string };
}

function collectChild(child: ChildProcess): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ stdout, stderr, code });
    });
  });
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) child.kill();
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
  }
}

async function waitUntil(
  predicate: () => Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(`Condition was not met within ${timeoutMs}ms`);
}

async function createReceiver(
  statusCode: number,
  body: string,
  delayMs = 0,
): Promise<{ server: http.Server; url: string; requests: () => number }> {
  let requests = 0;
  const server = http.createServer((_req, res) => {
    requests += 1;
    setTimeout(() => {
      res.writeHead(statusCode, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: body }));
    }, delayMs);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    requests: () => requests,
  };
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

test("two same-repo daemons wake watchers and preserve unseen inbox items through resolution", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-e2e-"));
  useRegistryDir(repo);
  const portA = await findFreePort(8100);
  const portB = await findFreePort(portA + 1);
  const daemonA = startDaemon({
    port: portA,
    dataDir: path.join(repo, "data-a"),
    repoRoot: repo,
    service: "agent-a",
  });
  const daemonB = startDaemon({
    port: portB,
    dataDir: path.join(repo, "data-b"),
    repoRoot: repo,
    service: "agent-b",
  });
  let watchChild: ChildProcess | undefined;
  let watchPromise: Promise<{ stdout: string; stderr: string; code: number | null }> | undefined;

  try {
    await Promise.all([waitListening(daemonA.server), waitListening(daemonB.server)]);
    const baseA = `http://127.0.0.1:${portA}`;
    const baseB = `http://127.0.0.1:${portB}`;

    daemonA.registerPeer({ url: "http://127.0.0.1:65530", label: "agent-b" });
    const ambiguous = await fetch(`${baseA}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonA.localSecret,
      },
      body: JSON.stringify({
        peer: "agent-b",
        topic: "duplicate-label",
        intent: "INTRO",
        body: { summary: "ambiguous", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(ambiguous.status, 409);

    const peers = await getJson<{ peers: Array<{ peer_name: string }> }>(`${baseA}/local/peers`, daemonA.localSecret);
    assert.ok(peers.peers.some(
      (peer) => peer.peer_name.startsWith("agent-b@"),
    ));

    const intro = await send(baseA, {
      repo,
      developer: "dev-a",
      service: "agent-a",
      intent: "INTRO",
      localSecret: daemonA.localSecret,
      target_url: baseB,
    });
    const bStatus = await getJson<{
      active_threads: Array<{ thread_id: string; seq?: number }>;
    }>(`${baseB}/local/status`, daemonB.localSecret);
    const bThread = bStatus.active_threads.find((thread) => thread.thread_id === intro.thread_id);
    assert.ok(bThread);

    const child = spawn(process.execPath, [
      path.resolve("dist/cli.js"),
      "watch",
      "--thread",
      intro.thread_id,
      "--since",
      String(bThread.seq ?? 0),
      "--timeout",
      "15",
      "--port",
      String(portB),
    ], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    watchChild = child;
    watchPromise = collectChild(child);
    void watchPromise.catch(() => {});

    const eventsWait = getJson<{
      events: Array<{
        seq: number;
        kind: string;
        direction?: string;
        intent?: string;
        thread_status?: string;
      }>;
      latest_seq: number;
      thread_status: string;
      next_action: string;
    }>(`${baseB}/local/events?thread_id=${intro.thread_id}&since_seq=${bThread.seq ?? 0}&timeout_sec=15`, daemonB.localSecret);

    await send(baseA, {
      repo,
      developer: "dev-a",
      service: "agent-a",
      intent: "PROPOSE_RESOLVE",
      localSecret: daemonA.localSecret,
      thread_id: intro.thread_id,
    });

    const eventWake = await eventsWait;
    assert.equal(eventWake.thread_status, "PROPOSED_RESOLVE");
    assert.equal(eventWake.next_action, "wait");
    assert.ok(eventWake.events.some(
      (event) => event.kind === "message" && event.direction === "IN" && event.intent === "PROPOSE_RESOLVE",
    ));
    assert.ok(eventWake.events.some(
      (event) => event.kind === "status" && event.thread_status === "PROPOSED_RESOLVE",
    ));
    assert.deepEqual(
      eventWake.events.map((event) => event.seq),
      [...eventWake.events.map((event) => event.seq)].sort((a, b) => a - b),
    );
    const watchOutput = await watchPromise;
    assert.equal(watchOutput.code, 0);
    const watched = JSON.parse(watchOutput.stdout) as {
      events: Array<{ kind: string; direction?: string; intent?: string }>;
    };
    assert.ok(watched.events.some(
      (event) => event.kind === "message" && event.direction === "IN" && event.intent === "PROPOSE_RESOLVE",
    ));

    const aStatus = await getJson<{
      active_threads: Array<{ thread_id: string; seq?: number }>;
    }>(`${baseA}/local/status`, daemonA.localSecret);
    const aThread = aStatus.active_threads.find((thread) => thread.thread_id === intro.thread_id);
    assert.ok(aThread);
    const terminalWait = getJson<{
      events: Array<{ kind: string; direction?: string; intent?: string }>;
      latest_seq: number;
      thread_status: string;
      next_action: string;
    }>(`${baseA}/local/events?thread_id=${intro.thread_id}&since_seq=${aThread.seq ?? 0}&timeout_sec=15`, daemonA.localSecret);

    await send(baseB, {
      repo,
      developer: "dev-b",
      service: "agent-b",
      intent: "CONFIRM_RESOLVE",
      localSecret: daemonB.localSecret,
      thread_id: intro.thread_id,
    });
    const inbox = await getJson<{
      messages: Array<{ status: string; envelope: { intent: string } }>;
    }>(`${baseB}/local/inbox?status=all&thread_id=${intro.thread_id}`, daemonB.localSecret);
    assert.ok(inbox.messages.some(
      (message) => message.envelope.intent === "INTRO" && message.status === "UNREAD",
    ));

    const resolved = await terminalWait;
    assert.equal(resolved.thread_status, "RESOLVED");
    assert.equal(resolved.next_action, "stop_resolved");
    assert.ok(resolved.events.some(
      (event) => event.kind === "message" && event.direction === "IN" && event.intent === "CONFIRM_RESOLVE",
    ));
  } finally {
    await stopChild(watchChild);
    await Promise.all([daemonA.close(), daemonB.close()]);
    rmSync(repo, { recursive: true, force: true });
  }
});

test("events stop on NEEDS_HUMAN and return peer_offline without a long wait", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-actions-"));
  useRegistryDir(repo);
  const portA = await findFreePort(8200);
  const portB = await findFreePort(portA + 1);
  const daemonA = startDaemon({
    port: portA,
    dataDir: path.join(repo, "data-a"),
    repoRoot: repo,
    service: "actions-a",
  });
  const daemonB = startDaemon({
    port: portB,
    dataDir: path.join(repo, "data-b"),
    repoRoot: repo,
    service: "actions-b",
  });

  try {
    await Promise.all([waitListening(daemonA.server), waitListening(daemonB.server)]);
    const baseA = `http://127.0.0.1:${portA}`;
    const baseB = `http://127.0.0.1:${portB}`;
    const escalated = await send(baseA, {
      repo,
      developer: "dev-a",
      service: "actions-a",
      intent: "NEEDS_HUMAN",
      localSecret: daemonA.localSecret,
      target_url: baseB,
    });
    await waitUntil(async () => {
      const status = await getJson<{
        active_threads: Array<{ thread_id: string }>;
      }>(`${baseB}/local/status`, daemonB.localSecret);
      return status.active_threads.some((thread) => thread.thread_id === escalated.thread_id);
    });
    const human = await getJson<{ next_action: string; thread_status: string }>(
      `${baseB}/local/events?thread_id=${escalated.thread_id}&since_seq=0&timeout_sec=60`,
      daemonB.localSecret,
    );
    assert.equal(human.thread_status, "NEEDS_HUMAN");
    assert.equal(human.next_action, "stop_needs_human");

    await waitUntil(async () => {
      const delivered = await getJson<{
        events: Array<{ delivery_status?: string }>;
      }>(`${baseA}/local/events?thread_id=${escalated.thread_id}&since_seq=0&timeout_sec=1`, daemonA.localSecret);
      return delivered.events.some((event) => event.delivery_status === "SENT");
    });

    const offlineStore = new WalkieStore(path.join(repo, "data-a"));
    const offlineThreadId = "thr_offline_peer";
    offlineStore.saveThread({
      thread_id: offlineThreadId,
      topic: "offline-peer",
      peer_url: "http://127.0.0.1:9",
      turn: 0,
      max_turns: 8,
      status: "OPEN",
      updated_at: new Date().toISOString(),
    });
    const before = Date.now();
    const offlineResult = await getJson<{ next_action: string }>(
      `${baseA}/local/events?thread_id=${offlineThreadId}&since_seq=100000&timeout_sec=60`,
      daemonA.localSecret,
    );
    assert.equal(offlineResult.next_action, "peer_offline");
    assert.ok(Date.now() - before < 1_500, "offline event wait should not park for the requested 60 seconds");
  } finally {
    await Promise.all([daemonA.close(), daemonB.close()]);
    rmSync(repo, { recursive: true, force: true });
  }
});

test("walkie watch exits 1 with the last_error when delivery fails", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-watch-failed-"));
  useRegistryDir(repo);
  const receiver = await createReceiver(400, "permanent receiver rejection", 100);
  const port = await findFreePort(8300);
  const daemon = startDaemon({
    port,
    dataDir: path.join(repo, ".walkie"),
    repoRoot: repo,
    service: "watch-failed",
  });
  let watchChild: ChildProcess | undefined;

  try {
    await waitListening(daemon.server);
    const baseUrl = `http://127.0.0.1:${port}`;
    const thread = await send(baseUrl, {
      repo,
      developer: "dev",
      service: "watch-failed",
      intent: "INTRO",
      localSecret: daemon.localSecret,
      target_url: receiver.url,
    });
    const child = spawn(process.execPath, [
      path.resolve("dist/cli.js"),
      "watch",
      "--thread",
      thread.thread_id,
      "--since",
      "0",
      "--timeout",
      "15",
      "--port",
      String(port),
    ], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    watchChild = child;
    const outcome = await collectChild(child);
    assert.equal(outcome.code, 1);
    assert.match(outcome.stderr, /HTTP 400:.*permanent receiver rejection/);

    const status = await getJson<{
      outbox_delivery: Array<{ thread_id: string; status: string; last_error: string | null }>;
    }>(`${baseUrl}/local/status`, daemon.localSecret);
    const failed = status.outbox_delivery.find((item) => item.thread_id === thread.thread_id);
    assert.equal(failed?.status, "FAILED");
    assert.match(failed?.last_error ?? "", /HTTP 400/);

    const inbox = await getJson<{
      outbox_delivery: Array<{ thread_id: string; last_error: string | null }>;
    }>(`${baseUrl}/local/inbox?status=all&thread_id=${thread.thread_id}`, daemon.localSecret);
    assert.match(inbox.outbox_delivery[0]?.last_error ?? "", /permanent receiver rejection/);

    const events = await getJson<{
      events: Array<{ delivery_status?: string; last_error?: string }>;
      outbox_delivery: Array<{ last_error: string | null }>;
    }>(`${baseUrl}/local/events?thread_id=${thread.thread_id}&since_seq=0&timeout_sec=1`, daemon.localSecret);
    const failedEvent = events.events.find((event) => event.delivery_status === "FAILED");
    assert.match(failedEvent?.last_error ?? "", /permanent receiver rejection/);
    assert.match(events.outbox_delivery[0]?.last_error ?? "", /permanent receiver rejection/);
  } finally {
    await stopChild(watchChild);
    await Promise.all([daemon.close(), closeServer(receiver.server)]);
    rmSync(repo, { recursive: true, force: true });
  }
});

test("walkie watch exits 1 when the initial daemon status request is offline", () => {
  const result = spawnSync(process.execPath, [
    path.resolve("dist/cli.js"),
    "watch",
    "--thread",
    "thr_missing",
    "--port",
    "65529",
  ], {
    encoding: "utf8",
    env: { ...process.env, WALKIE_REGISTRY_DIR: testRegistryDir },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^Walkie daemon is offline\.\r?\n$/);
});

test("5xx outbox delivery retries while 4xx fails fast", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-retry-"));
  useRegistryDir(repo);
  const transient = await createReceiver(503, "temporary unavailable");
  const permanent = await createReceiver(400, "invalid request");
  const port = await findFreePort(8400);
  const daemon = startDaemon({
    port,
    dataDir: path.join(repo, ".walkie"),
    repoRoot: repo,
    service: "retry-test",
  });

  try {
    await waitListening(daemon.server);
    const baseUrl = `http://127.0.0.1:${port}`;
    const retriedThread = await send(baseUrl, {
      repo,
      developer: "dev",
      service: "retry-test",
      intent: "INTRO",
      localSecret: daemon.localSecret,
      target_url: transient.url,
    });
    await waitUntil(async () => transient.requests() >= 2, 4_000);
    const retryStatus = await getJson<{
      outbox_delivery: Array<{ thread_id: string; status: string; attempts: number }>;
    }>(`${baseUrl}/local/status`, daemon.localSecret);
    const retry = retryStatus.outbox_delivery.find((item) => item.thread_id === retriedThread.thread_id);
    assert.equal(retry?.status, "RETRYING");
    assert.ok((retry?.attempts ?? 0) >= 2);

    const failedThread = await send(baseUrl, {
      repo,
      developer: "dev",
      service: "retry-test",
      intent: "INTRO",
      localSecret: daemon.localSecret,
      target_url: permanent.url,
    });
    await waitUntil(async () => {
      const current = await getJson<{
        outbox_delivery: Array<{ thread_id: string; status: string; attempts: number }>;
      }>(`${baseUrl}/local/status`, daemon.localSecret);
      return current.outbox_delivery.some(
        (item) => item.thread_id === failedThread.thread_id && item.status === "FAILED" && item.attempts === 1,
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    assert.equal(permanent.requests(), 1);
  } finally {
    await daemon.close();
    await Promise.all([closeServer(transient.server), closeServer(permanent.server)]);
    rmSync(repo, { recursive: true, force: true });
  }
});

test("inbox empty-poll hint appears on the second empty poll and resets on a message", () => {
  const emptyPolls = new Map<string, number>();
  const data: Record<string, unknown> = { count: 0 };
  updatePollingBudgetHint(data, "thr_poll", emptyPolls);
  assert.equal(data.polling_budget_hint, undefined);
  updatePollingBudgetHint(data, "thr_poll", emptyPolls);
  assert.match(String(data.polling_budget_hint), /2 consecutive empty polls/);
  assert.match(String(data.polling_budget_hint), /walkie watch --thread <id>/);

  data.count = 1;
  updatePollingBudgetHint(data, "thr_poll", emptyPolls);
  assert.equal(emptyPolls.get("thr_poll"), 0);
  assert.equal(data.polling_budget_hint, undefined);
  data.count = 0;
  updatePollingBudgetHint(data, "thr_poll", emptyPolls);
  assert.equal(data.polling_budget_hint, undefined);
  updatePollingBudgetHint(data, "thr_poll", emptyPolls);
  assert.match(String(data.polling_budget_hint), /2 consecutive empty polls/);
});

test("thread event retention is capped without resetting sequence across restart", () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "walkie-v13-events-"));
  const store = new WalkieStore(dataDir);
  const threadId = "thr_retention";
  const createEnvelope = (messageNumber: number) => EnvelopeSchema.parse({
    protocol: "walkie/1.0",
    message_id: `msg_retention_${messageNumber}`,
    thread_id: threadId,
    topic: "retention",
    timestamp: new Date().toISOString(),
    turn: messageNumber,
    max_turns: 50,
    intent: "QUESTION",
    sender: {
      agent_id: "peer@service:main",
      service: "service",
      branch: "main",
      model: "test",
      effort: "medium",
      git_sha: "no-git",
    },
    freshness: { mode: "fresh_read", files_checked: [] },
    body: { summary: "message", details: "", claims: [], ask: null },
  });

  try {
    for (let index = 1; index <= 205; index++) store.receiveIncoming(createEnvelope(index));
    const retained = store.getThreadEvents(threadId);
    assert.equal(store.getThread(threadId)?.seq, 205);
    assert.equal(retained.length, 200);
    assert.equal(retained[0].seq, 6);
    assert.equal(retained.at(-1)?.seq, 205);

    const restartedStore = new WalkieStore(dataDir);
    restartedStore.receiveIncoming(createEnvelope(206));
    assert.equal(restartedStore.getThread(threadId)?.seq, 206);
    assert.equal(restartedStore.getThreadEvents(threadId)[0].seq, 7);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("dirty_files is capped at 50 paths plus an omitted-count marker", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-dirty-"));
  try {
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", [
      "-c", "user.name=Walkie Test",
      "-c", "user.email=walkie-test@example.invalid",
      "commit", "--allow-empty", "-m", "initial",
    ], { cwd: repo, stdio: "ignore" });
    for (let index = 0; index < 55; index++) {
      writeFileSync(path.join(repo, `file-${index}.txt`), "dirty\n");
    }
    const snapshot = inspectGit(repo);
    assert.equal(snapshot.dirty_files.length, 51);
    assert.equal(snapshot.dirty_files[50], "... (+5 more)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("hooks expose only local counts, thread IDs, and peer name", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-hook-"));
  const receiver = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      local_peer_name: "local-agent",
      pending_count: 1,
      unread_count: 1,
      items: [{
        status: "UNREAD",
        thread_id: "thr_safe_id",
        topic: "RAW_TOPIC_SECRET",
        from: "RAW_AGENT_ID_SECRET",
        intent: "QUESTION",
        turn: 1,
        max_turns: 16,
        summary: "RAW_SUMMARY_SECRET",
      }],
    }));
  });
  await new Promise<void>((resolve, reject) => {
    receiver.once("error", reject);
    receiver.listen(0, "127.0.0.1", resolve);
  });
  const address = receiver.address();
  assert.ok(address && typeof address !== "string");

  try {
    for (const input of [
      { hook_event_name: "SessionStart" },
      { hook_event_name: "UserPromptSubmit" },
      { hookEventName: "SessionStart" },
    ]) {
      const hookChild = spawn(process.execPath, [
        path.resolve("dist/cli.js"),
        "hook",
        "--port",
        String(address.port),
      ], {
        cwd: repo,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, WALKIE_REGISTRY_DIR: path.join(repo, ".registry") },
      });
      const hookResult = collectChild(hookChild);
      hookChild.stdin?.end(JSON.stringify(input));
      const outcome = await hookResult;
      assert.equal(outcome.code, 0, outcome.stderr);
      assert.match(outcome.stdout, /local-agent/);
      assert.match(outcome.stdout, /thr_safe_id/);
      assert.doesNotMatch(outcome.stdout, /RAW_TOPIC_SECRET|RAW_AGENT_ID_SECRET|RAW_SUMMARY_SECRET/);
    }
  } finally {
    await closeServer(receiver);
    rmSync(repo, { recursive: true, force: true });
  }
});

test("init writes portable PATH-based commands", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-init-"));
  try {
    runInit({
      targetDir: repo,
      agent: "all",
      port: 6789,
      developer: "test",
      service: "portable",
    });
    const mcp = JSON.parse(readFileSync(path.join(repo, ".mcp.json"), "utf8")) as {
      mcpServers: { walkie: { command: string; args: string[]; env: Record<string, string> } };
    };
    assert.equal(mcp.mcpServers.walkie.command, "walkie");
    assert.deepEqual(mcp.mcpServers.walkie.args, ["mcp"]);
    assert.equal(mcp.mcpServers.walkie.env.WALKIE_REPO_PATH, undefined);

    const files = [
      path.join(repo, ".mcp.json"),
      path.join(repo, ".github", "hooks", "walkie.json"),
      path.join(repo, ".claude", "settings.json"),
      path.join(repo, ".agents", "hooks.json"),
    ];
    const generated = files.map((file) => readFileSync(file, "utf8")).join("\n");
    assert.doesNotMatch(generated, new RegExp(repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(generated, /walkie hook/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("walkie_session_start defaults to preview without /local/send or state, and sends only with mode='send'", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-v13-mcp-gate-"));
  useRegistryDir(repo);
  const dataDir = path.join(repo, ".walkie");
  const receiver = await createReceiver(202, "accepted");
  const port = await findFreePort(8500);
  const daemon = startDaemon({
    port,
    dataDir,
    repoRoot: repo,
    service: "mcp-gate",
  });

  const seenRequests: Array<{ method: string; url: string }> = [];
  const spyProxy = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/";
    const method = req.method ?? "GET";
    seenRequests.push({ method, url: reqUrl });
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      try {
        const body = chunks.length > 0 ? Buffer.concat(chunks).toString("utf8") : undefined;
        const headers: Record<string, string> = {};
        if (req.headers["content-type"]) headers["content-type"] = String(req.headers["content-type"]);
        if (req.headers["x-walkie-local-secret"]) {
          headers["x-walkie-local-secret"] = String(req.headers["x-walkie-local-secret"]);
        }
        const upstream = await fetch(`http://127.0.0.1:${port}${reqUrl}`, {
          method,
          headers,
          body,
        });
        const upstreamBody = await upstream.text();
        res.writeHead(upstream.status, {
          "content-type": upstream.headers.get("content-type") ?? "application/json",
        });
        res.end(upstreamBody);
      } catch (err) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
  });

  await Promise.all([
    waitListening(daemon.server),
    new Promise<void>((resolve, reject) => {
      spyProxy.once("error", reject);
      spyProxy.listen(0, "127.0.0.1", resolve);
    }),
  ]);
  const spyAddress = spyProxy.address();
  assert.ok(spyAddress && typeof spyAddress !== "string");
  const spyUrl = `http://127.0.0.1:${spyAddress.port}`;
  daemon.registerPeer({ url: receiver.url, label: "peer-svc" });

  const mcpServer = createMcpServer({
    daemonUrl: spyUrl,
    repoPath: repo,
    dataDir,
    developer: "dev-a",
    service: "mcp-gate",
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "walkie-test-client", version: "1.0.0" });
  await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const toolList = await client.listTools();
    assert.equal(toolList.tools.length, 6);

    const baseArgs = {
      peer: "peer-svc",
      topic: "auth-refresh-401",
      scope: "Bug A",
      selected_bugs: ["Bug A: 401 on token refresh"],
      summary: "Refresh returns 401 when cookie lacks SameSite=None",
      details: "Reproduced locally on POST /auth/refresh",
      ask: "Check auth middleware logs for refresh_token cookie presence",
    };

    // 1. Default (omitted mode) -> preview only, 0 /local/send calls, 0 thread/outbox state
    const defaultResult = await client.callTool({
      name: "walkie_session_start",
      arguments: baseArgs,
    });
    assert.notEqual(defaultResult.isError, true);
    const defaultText = (defaultResult.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    assert.match(defaultText, /Pre-Send Recap/);
    assert.match(defaultText, /\*\*Peer:\*\* peer-svc/);
    assert.match(defaultText, /\*\*Scope \/ Selected Bug\(s\):\*\* Bug A \(Bug A: 401 on token refresh\)/);
    assert.match(defaultText, /\*\*Context:\*\* Refresh returns 401/);
    assert.match(defaultText, /\*\*First Ask:\*\* Check auth middleware logs/);
    assert.match(defaultText, /STOP/);
    assert.match(defaultText, /y\/n/);
    assert.match(defaultText, /mode:\s*"send"/);
    assert.equal(seenRequests.filter((r) => r.url === "/local/send").length, 0);

    // 2. Explicit mode: "preview" -> still 0 /local/send calls, 0 thread/outbox state
    const previewResult = await client.callTool({
      name: "walkie_session_start",
      arguments: { ...baseArgs, mode: "preview" },
    });
    assert.notEqual(previewResult.isError, true);
    assert.equal(seenRequests.filter((r) => r.url === "/local/send").length, 0);

    const store = new WalkieStore(dataDir);
    assert.equal(store.listThreads().length, 0);
    assert.equal(store.listOutbox().length, 0);
    assert.equal(receiver.requests(), 0);
    const statusBeforeSend = await getJson<{
      active_threads: unknown[];
      outbox_delivery: unknown[];
    }>(`http://127.0.0.1:${port}/local/status`, daemon.localSecret);
    assert.equal(statusBeforeSend.active_threads.length, 0);
    assert.equal(statusBeforeSend.outbox_delivery.length, 0);

    // 3. Explicit mode: "send" -> calls /local/send and creates thread + outbox entry
    const sendResult = await client.callTool({
      name: "walkie_session_start",
      arguments: { ...baseArgs, mode: "send" },
    });
    assert.notEqual(sendResult.isError, true);
    assert.equal(seenRequests.filter((r) => r.url === "/local/send").length, 1);

    const sendText = (sendResult.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    const parsedSend = JSON.parse(sendText) as {
      handshake: { thread_id: string; status: string };
    };
    assert.match(parsedSend.handshake.thread_id, /^thr_/);
    assert.equal(store.listThreads().length, 1);
    assert.ok(store.listOutbox().some((item) => item.envelope.thread_id === parsedSend.handshake.thread_id));
    await waitUntil(async () => receiver.requests() === 1);
    const statusAfterSend = await getJson<{
      active_threads: Array<{ thread_id: string }>;
    }>(`http://127.0.0.1:${port}/local/status`, daemon.localSecret);
    assert.equal(statusAfterSend.active_threads.length, 1);
    assert.equal(statusAfterSend.active_threads[0]?.thread_id, parsedSend.handshake.thread_id);

    // 4. /walkie prompt encodes multi-bug disambiguation & recap gate
    const promptResult = await client.getPrompt({ name: "walkie" });
    const promptText = promptResult.messages[0]?.content.type === "text"
      ? promptResult.messages[0].content.text
      : "";
    assert.match(promptText, /Bug A/);
    assert.match(promptText, /Bug B/);
    assert.match(promptText, /Pre-Send Recap/);
    assert.match(promptText, /mode: "send"/);
    assert.match(promptText, /y.*\/.*n|y`\/`n/);
  } finally {
    await Promise.all([client.close(), mcpServer.close()]);
    await Promise.all([daemon.close(), closeServer(spyProxy), closeServer(receiver.server)]);
    rmSync(repo, { recursive: true, force: true });
  }
});
