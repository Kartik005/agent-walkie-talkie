import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import type http from "node:http";
import { envMaxTurns, envPort, loadConfig } from "../config.js";
import { hasValidRemoteAuth, startDaemon } from "../daemon/server.js";
import { findFreePort } from "../daemon/registry.js";
import { scrubText } from "../protocol/scrubber.js";

const previousRegistryDir = process.env.WALKIE_REGISTRY_DIR;
const testRegistryDir = mkdtempSync(path.join(tmpdir(), "walkie-registry-v12-"));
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

async function stopTestDaemon(
  daemon: Awaited<ReturnType<typeof startDaemon>>,
  repo: string,
): Promise<void> {
  await daemon.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  rmSync(repo, { recursive: true, force: true });
}

test("config precedence and known key resolution", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-config-"));
  const dataDir = path.join(repo, ".walkie");
  useRegistryDir(repo);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({
    port: 7100,
    max_turns: 9,
    memory_mode: "strict",
    dials: { disclosure: 6 },
    default_dials: { disclosure: 6, trust: 5, autonomy: 7, instrumentation: 4 },
  }));

  const config = loadConfig({ repoRoot: repo });
  assert.equal(config.port, 7100);
  assert.equal(config.maxTurns, 9);
  assert.equal(config.memoryMode, "strict");

  process.env.WALKIE_PORT = "7200";
  process.env.WALKIE_MAX_TURNS = "12";
  try {
    assert.equal(envPort(), 7200);
    assert.equal(envMaxTurns(), 12);
  } finally {
    delete process.env.WALKIE_PORT;
    delete process.env.WALKIE_MAX_TURNS;
  }

  rmSync(repo, { recursive: true, force: true });
});

test("daemon public-url without token fails closed", () => {
  const cli = path.resolve("dist/cli.js");
  const result = spawnSync(process.execPath, [
    cli,
    "daemon",
    "--public-url",
    "https://example.test",
  ], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires a non-empty --token/i);
});

test("daemon public-url rejects whitespace token", () => {
  const cli = path.resolve("dist/cli.js");
  const result = spawnSync(process.execPath, [
    cli,
    "daemon",
    "--public-url",
    "https://example.test",
    "--token",
    " ",
  ], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires a non-empty --token/i);
});

test("X-Walkie-Token is required and timing-safe matching rejects bad tokens", () => {
  assert.equal(hasValidRemoteAuth("wlk_secret", ""), false);
  assert.equal(hasValidRemoteAuth(undefined, "wlk_secret"), false);
  assert.equal(hasValidRemoteAuth("wlk_secret", "wlk_wrong"), false);
  assert.equal(hasValidRemoteAuth("wlk_secret", "wlk_secret"), true);
});

test("unknown thread returns 404 and normal turn cap returns 409", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-server-"));
  useRegistryDir(repo);
  const dataDir = path.join(repo, ".walkie");
  const port = await findFreePort(7800);
  const daemon = startDaemon({
    port,
    dataDir,
    repoRoot: repo,
    service: "test",
  });
  await waitListening(daemon.server);

  try {
    const unknown = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        thread_id: "thr_not_real",
        target_url: "http://127.0.0.1:9999",
        topic: "test",
        intent: "QUESTION",
        max_turns: 1,
        body: { summary: "unknown", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(unknown.status, 404);

    const start = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        target_url: "http://127.0.0.1:9999",
        repo_path: repo,
        topic: "cap-test",
        intent: "QUESTION",
        max_turns: 1,
        body: { summary: "first", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(start.status, 202);
    const first = await start.json() as { thread_id: string };

    const capped = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        thread_id: first.thread_id,
        topic: "cap-test",
        intent: "QUESTION",
        max_turns: 1,
        body: { summary: "second", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(capped.status, 409);
  } finally {
    await stopTestDaemon(daemon, repo);
  }
});

test("SSRF allowlist blocks unregistered remote send targets", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-ssrf-"));
  useRegistryDir(repo);
  const port = await findFreePort(7810);
  const daemon = startDaemon({
    port,
    dataDir: path.join(repo, ".walkie"),
    repoRoot: repo,
    service: "ssrf-test",
  });
  await waitListening(daemon.server);

  try {
    const blocked = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        target_url: "https://example.invalid",
        topic: "ssrf",
        intent: "QUESTION",
        body: { summary: "blocked", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(blocked.status, 403);
    assert.match(await blocked.text(), /not a connected peer/i);

    const handshake = await fetch(`http://127.0.0.1:${port}/handshake`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        public_url: "https://peer.example",
        token: "wlk_peer",
        peer_name: "peer",
      }),
    });
    assert.equal(handshake.status, 200);

    const bound = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        target_url: "https://peer.example",
        topic: "bound",
        intent: "QUESTION",
        body: { summary: "allowed", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(bound.status, 202);
  } finally {
    await stopTestDaemon(daemon, repo);
  }
});

test("proxy header spoofing rejects local control and shutdown routes", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-proxy-"));
  useRegistryDir(repo);
  const port = await findFreePort(7820);
  const daemon = startDaemon({
    port,
    dataDir: path.join(repo, ".walkie"),
    repoRoot: repo,
    service: "proxy-test",
  });
  await waitListening(daemon.server);

  try {
    for (const header of ["x-forwarded-for", "cf-connecting-ip"]) {
      const statusRes = await fetch(`http://127.0.0.1:${port}/local/status`, {
        headers: { [header]: "203.0.113.10" },
      });
      assert.equal(statusRes.status, 403);
      assert.match(await statusRes.text(), /loopback-only/i);

      const shutdownRes = await fetch(`http://127.0.0.1:${port}/_shutdown`, {
        method: "POST",
        headers: { [header]: "203.0.113.10" },
      });
      assert.equal(shutdownRes.status, 403);
      assert.match(await shutdownRes.text(), /loopback-only/i);
    }
  } finally {
    await stopTestDaemon(daemon, repo);
  }
});

test("/message rejects payloads exceeding 64 KB", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-cap-"));
  useRegistryDir(repo);
  const port = await findFreePort(7830);
  const daemon = startDaemon({
    port,
    dataDir: path.join(repo, ".walkie"),
    repoRoot: repo,
    service: "cap-test",
  });
  await waitListening(daemon.server);

  try {
    const response = await fetch(`http://127.0.0.1:${port}/message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: " ".repeat(65_537),
    });
    assert.equal(response.status, 413);
    assert.match(await response.text(), /Payload too large/i);
  } finally {
    await stopTestDaemon(daemon, repo);
  }
});

test("scrubber redacts secret classes without mangling git SHAs", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const input = [
    "-----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY-----",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9",
    "Basic dXNlcjpwYXNzd29yZA==",
    "postgresql://alice:p@ssword@db.example.com/app",
    "mongodb://user:mongo-pass@db.example.com/app",
    "OPENAI sk-abcdefghijklmnop123456",
    "GITHUB ghp_abcdefghijklmnopqrst",
    "STRIPE sk_live_abcdefghijklmnopqrst",
    "password = \"supersecret\"",
    "api_key: abcdefgh123456",
    `git_sha=${sha}`,
  ].join("\n");

  const result = scrubText(input);
  assert.ok(result.count > 0);
  assert.doesNotMatch(result.text, /BEGIN RSA PRIVATE KEY|eyJhbGci|dXNlcjpwYXNzd29yZA|p@ssword|mongo-pass|sk-abcdefghijklmnop|ghp_/i);
  assert.match(result.text, /\[REDACTED:private_key\]/);
  assert.match(result.text, /\[REDACTED:auth_token\]/);
  assert.match(result.text, /\[REDACTED:db_password\]/);
  assert.match(result.text, /\[REDACTED:api_key\]/);
  assert.match(result.text, /\[REDACTED:secret\]/);
  assert.ok(result.text.includes(`git_sha=${sha}`));
});

test("CONFIRM_RESOLVE and NEEDS_HUMAN bypass max_turns", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-bypass-"));
  useRegistryDir(repo);
  const port = await findFreePort(7840);
  const daemon = startDaemon({
    port,
    dataDir: path.join(repo, ".walkie"),
    repoRoot: repo,
    service: "bypass-test",
  });
  await waitListening(daemon.server);

  const envelope = (threadId: string, intent: "PROPOSE_RESOLVE" | "NEEDS_HUMAN", turn: number) => ({
    protocol: "walkie/1.0",
    message_id: `msg_${threadId}_${intent}_${turn}`,
    thread_id: threadId,
    topic: "bypass",
    timestamp: new Date().toISOString(),
    turn,
    max_turns: 1,
    intent,
    sender: {
      agent_id: "peer@remote:main",
      service: "remote",
      branch: "main",
      model: "test",
      effort: "medium",
      git_sha: "0123456789abcdef0123456789abcdef01234567",
      callback_url: "http://127.0.0.1:9999",
    },
    freshness: { mode: "git_verified", files_checked: [] },
    body: { summary: intent, details: "", claims: [], ask: null },
  });

  try {
    const confirmThread = "thr_confirm_bypass";
    const proposal = await fetch(`http://127.0.0.1:${port}/message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(envelope(confirmThread, "PROPOSE_RESOLVE", 1)),
    });
    assert.equal(proposal.status, 202);

    const confirm = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        thread_id: confirmThread,
        topic: "bypass",
        intent: "CONFIRM_RESOLVE",
        max_turns: 1,
        body: { summary: "confirmed", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(confirm.status, 202);

    const needsHumanStart = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        target_url: "http://127.0.0.1:9999",
        topic: "human",
        intent: "QUESTION",
        max_turns: 1,
        body: { summary: "first turn", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(needsHumanStart.status, 202);
    const needsHumanFirst = await needsHumanStart.json() as { thread_id: string };

    const needsHuman = await fetch(`http://127.0.0.1:${port}/local/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walkie-local-secret": daemon.localSecret,
      },
      body: JSON.stringify({
        thread_id: needsHumanFirst.thread_id,
        topic: "human",
        intent: "NEEDS_HUMAN",
        max_turns: 1,
        body: { summary: "escalate", details: "", claims: [], ask: null },
      }),
    });
    assert.equal(needsHuman.status, 202);
  } finally {
    await stopTestDaemon(daemon, repo);
  }
});
