import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { runInit } from "../adapters/init.js";
import { findFreePort } from "../daemon/registry.js";
import { startDaemon } from "../daemon/server.js";
import { WalkieStore } from "../daemon/store.js";

const previousRegistryDir = process.env.WALKIE_REGISTRY_DIR;
const suiteRegistryDir = mkdtempSync(path.join(tmpdir(), "walkie-registry-stop-"));
process.env.WALKIE_REGISTRY_DIR = suiteRegistryDir;
after(() => {
  if (previousRegistryDir === undefined) delete process.env.WALKIE_REGISTRY_DIR;
  else process.env.WALKIE_REGISTRY_DIR = previousRegistryDir;
  rmSync(suiteRegistryDir, { recursive: true, force: true });
});

function waitListening(server: http.Server): Promise<void> {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
}

function collectChild(child: ReturnType<typeof spawn>): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => err.push(c));
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function runStopHook(opts: {
  cwd: string;
  port: number;
  dataDir: string;
  registryDir: string;
  stopHookActive?: boolean;
  waitSec?: number;
}) {
  const args = [
    path.resolve("dist/cli.js"),
    "hook",
    "--port",
    String(opts.port),
    "--data-dir",
    opts.dataDir,
  ];
  if (opts.waitSec !== undefined) {
    args.push("--wait-sec", String(opts.waitSec));
  }
  const child = spawn(process.execPath, args, {
    cwd: opts.cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      WALKIE_REGISTRY_DIR: opts.registryDir,
      WALKIE_STOP_WAIT_SEC: String(opts.waitSec ?? 2),
    },
  });
  const done = collectChild(child);
  child.stdin?.end(
    JSON.stringify({
      hook_event_name: "Stop",
      ...(opts.stopHookActive !== undefined ? { stop_hook_active: opts.stopHookActive } : {}),
    }),
  );
  return done;
}

test("Claude Stop hook init sets timeout 210 while keeping SessionStart/UserPromptSubmit fast", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-stop-init-"));
  try {
    runInit({
      targetDir: repo,
      agent: "claude",
      port: 6789,
      developer: "dev",
      service: "svc",
    });
    const settings = JSON.parse(
      readFileSync(path.join(repo, ".claude", "settings.json"), "utf8"),
    ) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string; timeout: number }> }>>;
    };
    assert.equal(settings.hooks.SessionStart[0].hooks[0].timeout, 5);
    assert.equal(settings.hooks.UserPromptSubmit[0].hooks[0].timeout, 5);
    assert.equal(settings.hooks.Stop[0].hooks[0].timeout, 210);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("Stop hook fast paths: offline daemon and no OPEN threads exit 0 with empty stdout", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-stop-fast-"));
  const registryDir = path.join(repo, ".registry");
  process.env.WALKIE_REGISTRY_DIR = registryDir;
  const dataDir = path.join(repo, ".walkie");
  const port = await findFreePort(8700);

  try {
    // 1. Offline daemon -> immediate exit 0, empty stdout
    const offline = await runStopHook({ cwd: repo, port, dataDir, registryDir, waitSec: 2 });
    assert.equal(offline.code, 0, offline.stderr);
    assert.equal(offline.stdout, "");

    // 2. Online daemon with no OPEN threads -> immediate exit 0, empty stdout
    const daemon = startDaemon({ port, dataDir, repoRoot: repo, service: "stop-fast" });
    await waitListening(daemon.server);
    try {
      const noThreads = await runStopHook({ cwd: repo, port, dataDir, registryDir, waitSec: 2 });
      assert.equal(noThreads.code, 0, noThreads.stderr);
      assert.equal(noThreads.stdout, "");
    } finally {
      await daemon.close();
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("Stop hook waits on OPEN thread, blocks cleanly on peer reply, and guards infinite loops", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-stop-loop-"));
  const registryDir = path.join(repo, ".registry");
  process.env.WALKIE_REGISTRY_DIR = registryDir;
  const dataA = path.join(repo, "data-a");
  const dataB = path.join(repo, "data-b");
  const portA = await findFreePort(8720);
  const portB = await findFreePort(portA + 1);

  const daemonA = startDaemon({ port: portA, dataDir: dataA, repoRoot: repo, service: "svc-a" });
  const daemonB = startDaemon({ port: portB, dataDir: dataB, repoRoot: repo, service: "svc-b" });
  await Promise.all([waitListening(daemonA.server), waitListening(daemonB.server)]);
  const baseA = `http://127.0.0.1:${portA}`;
  const baseB = `http://127.0.0.1:${portB}`;

  try {
    // 1. Daemon A sends INTRO -> thread is OPEN, last_direction is OUT
    const sendRes = await fetch(`${baseA}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonA.localSecret,
      },
      body: JSON.stringify({
        peer: "svc-b",
        repo_path: repo,
        developer: "dev-a",
        service: "svc-a",
        topic: "SECRET_TOPIC_LEAK",
        intent: "INTRO",
        body: { summary: "SECRET_SUMMARY_LEAK", details: "", claims: [], ask: "check" },
      }),
    });
    assert.equal(sendRes.status, 202);
    const intro = (await sendRes.json()) as { thread_id: string };

    // Wait for delivery to Daemon B
    await new Promise((r) => setTimeout(r, 200));

    // 2. Start waiting Stop hook on Daemon A, then Daemon B replies with secret peer text
    const stopWaitPromise = runStopHook({
      cwd: repo,
      port: portA,
      dataDir: dataA,
      registryDir,
      waitSec: 4,
    });
    await new Promise((r) => setTimeout(r, 150));

    const replyRes = await fetch(`${baseB}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonB.localSecret,
      },
      body: JSON.stringify({
        thread_id: intro.thread_id,
        repo_path: repo,
        developer: "dev-b",
        service: "svc-b",
        topic: "SECRET_PEER_TOPIC",
        intent: "EVIDENCE",
        body: { summary: "SECRET_PEER_SUMMARY", details: "", claims: [], ask: "verify" },
      }),
    });
    assert.equal(replyRes.status, 202);

    const blocked = await stopWaitPromise;
    assert.equal(blocked.code, 0, blocked.stderr);
    const parsedBlock = JSON.parse(blocked.stdout) as { decision: string; reason: string };
    assert.equal(parsedBlock.decision, "block");
    assert.match(parsedBlock.reason, new RegExp(`thread ${intro.thread_id} \\(1 unread\\)`));
    assert.doesNotMatch(blocked.stdout, /SECRET_PEER_TOPIC|SECRET_PEER_SUMMARY|dev-b@svc-b/);

    // 3. Repeat Stop hook with stop_hook_active=true at unchanged seq -> MUST exit 0 with empty stdout
    const loopGuarded = await runStopHook({
      cwd: repo,
      port: portA,
      dataDir: dataA,
      registryDir,
      stopHookActive: true,
      waitSec: 2,
    });
    assert.equal(loopGuarded.code, 0, loopGuarded.stderr);
    assert.equal(loopGuarded.stdout, "");

    // 4. Agent claims/reads inbox and sends EVIDENCE -> peer replies with a newer seq -> blocking allowed even with stop_hook_active=true
    const inboxRes = await fetch(`${baseA}/local/inbox?thread_id=${intro.thread_id}`, {
      headers: { "x-walkie-local-secret": daemonA.localSecret },
    });
    assert.equal(inboxRes.status, 200);

    const turn3 = await fetch(`${baseA}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonA.localSecret,
      },
      body: JSON.stringify({
        thread_id: intro.thread_id,
        repo_path: repo,
        developer: "dev-a",
        service: "svc-a",
        topic: "ok",
        intent: "EVIDENCE",
        body: { summary: "checked", details: "", claims: [], ask: "more" },
      }),
    });
    assert.equal(turn3.status, 202);
    await new Promise((r) => setTimeout(r, 200));

    const secondWait = runStopHook({
      cwd: repo,
      port: portA,
      dataDir: dataA,
      registryDir,
      stopHookActive: true,
      waitSec: 4,
    });
    await new Promise((r) => setTimeout(r, 150));

    const reply2Res = await fetch(`${baseB}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonB.localSecret,
      },
      body: JSON.stringify({
        thread_id: intro.thread_id,
        repo_path: repo,
        developer: "dev-b",
        service: "svc-b",
        topic: "ok",
        intent: "EVIDENCE",
        body: { summary: "SECRET_TURN4", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(reply2Res.status, 202);

    const blockedAgain = await secondWait;
    assert.equal(blockedAgain.code, 0, blockedAgain.stderr);
    const parsedSecondBlock = JSON.parse(blockedAgain.stdout) as { decision: string; reason: string };
    assert.equal(parsedSecondBlock.decision, "block");
    assert.doesNotMatch(blockedAgain.stdout, /SECRET_TURN4/);

    // 5. Agent reads inbox and sends PROPOSE_RESOLVE -> peer sends CONFIRM_RESOLVE -> RESOLVED exits 0 with empty stdout
    await fetch(`${baseA}/local/inbox?thread_id=${intro.thread_id}`, {
      headers: { "x-walkie-local-secret": daemonA.localSecret },
    });
    const proposeRes = await fetch(`${baseA}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonA.localSecret,
      },
      body: JSON.stringify({
        thread_id: intro.thread_id,
        repo_path: repo,
        developer: "dev-a",
        service: "svc-a",
        topic: "ok",
        intent: "PROPOSE_RESOLVE",
        body: { summary: "fixed", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(proposeRes.status, 202);
    await new Promise((r) => setTimeout(r, 200));

    const resolveWait = runStopHook({
      cwd: repo,
      port: portA,
      dataDir: dataA,
      registryDir,
      stopHookActive: true,
      waitSec: 4,
    });
    await new Promise((r) => setTimeout(r, 150));

    const confirmRes = await fetch(`${baseB}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemonB.localSecret,
      },
      body: JSON.stringify({
        thread_id: intro.thread_id,
        repo_path: repo,
        developer: "dev-b",
        service: "svc-b",
        topic: "ok",
        intent: "CONFIRM_RESOLVE",
        body: { summary: "confirmed", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(confirmRes.status, 202);

    const resolvedOutcome = await resolveWait;
    assert.equal(resolvedOutcome.code, 0, resolvedOutcome.stderr);
    assert.equal(resolvedOutcome.stdout, "");

    // 6. Now thread is RESOLVED -> Stop fast path exits 0 with empty stdout
    const afterResolved = await runStopHook({
      cwd: repo,
      port: portA,
      dataDir: dataA,
      registryDir,
      waitSec: 2,
    });
    assert.equal(afterResolved.code, 0, afterResolved.stderr);
    assert.equal(afterResolved.stdout, "");
  } finally {
    await Promise.all([daemonA.close(), daemonB.close()]);
    rmSync(repo, { recursive: true, force: true });
  }
});

test("Hallucinated thread_id is rejected cleanly across send, inbox, and watch without ghost state", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-ghost-thread-"));
  const registryDir = path.join(repo, ".registry");
  process.env.WALKIE_REGISTRY_DIR = registryDir;
  const dataDir = path.join(repo, ".walkie");
  const port = await findFreePort(8750);
  const daemon = startDaemon({ port, dataDir, repoRoot: repo, service: "ghost-test" });
  await waitListening(daemon.server);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const sendGhost = await fetch(`${baseUrl}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        thread_id: "thr_hallucinated",
        topic: "ghost",
        intent: "QUESTION",
        body: { summary: "ghost", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(sendGhost.status, 404);

    const inboxGhost = await fetch(`${baseUrl}/local/inbox?thread_id=thr_hallucinated&wait_sec=5`, {
      headers: { "x-walkie-local-secret": daemon.localSecret },
    });
    assert.equal(inboxGhost.status, 404);

    const watchChild = spawn(
      process.execPath,
      [path.resolve("dist/cli.js"), "watch", "--thread", "thr_hallucinated", "--port", String(port)],
      {
        cwd: repo,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, WALKIE_REGISTRY_DIR: registryDir },
      },
    );
    const watchGhost = await collectChild(watchChild);
    assert.equal(watchGhost.code, 1);
    assert.match(watchGhost.stderr, /Unknown thread/i);

    const watchSinceChild = spawn(
      process.execPath,
      [path.resolve("dist/cli.js"), "watch", "--thread", "thr_hallucinated", "--since", "0", "--port", String(port)],
      {
        cwd: repo,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, WALKIE_REGISTRY_DIR: registryDir },
      },
    );
    const watchSinceGhost = await collectChild(watchSinceChild);
    assert.equal(watchSinceGhost.code, 1);
    assert.match(watchSinceGhost.stderr, /Unknown thread_id/i);

    const store = new WalkieStore(dataDir);
    assert.equal(store.getThread("thr_hallucinated"), null);
    assert.equal(store.listThreads().length, 0);
  } finally {
    await daemon.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("daemon rejects non-https --public-url values unless loopback", () => {
  const cli = path.resolve("dist/cli.js");
  const res = spawnSync(
    process.execPath,
    [cli, "daemon", "--public-url", "http://insecure.example.test", "--token", "wlk_tok"],
    { encoding: "utf8" },
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /https:\/\//i);
});
