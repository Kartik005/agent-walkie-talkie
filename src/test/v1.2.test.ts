import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import type http from "node:http";
import { envMaxTurns, envPort, loadConfig } from "../config.js";
import { hasValidRemoteAuth, startDaemon } from "../daemon/server.js";
import { findFreePort } from "../daemon/registry.js";

function waitListening(server: http.Server): Promise<void> {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
}

test("config precedence and known key resolution", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-config-"));
  const dataDir = path.join(repo, ".walkie");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({
    port: 7100,
    max_turns: 9,
    memory_mode: "strict",
    default_dials: { disclosure: 6, trust: 5, autonomy: 7, instrumentation: 4 },
  }));

  const config = loadConfig({ repoRoot: repo });
  assert.equal(config.port, 7100);
  assert.equal(config.maxTurns, 9);
  assert.equal(config.memoryMode, "strict");
  assert.deepEqual(config.defaultDials, {
    disclosure: 6,
    trust: 5,
    autonomy: 7,
    instrumentation: 4,
  });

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
      headers: { "content-type": "application/json" },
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
      headers: { "content-type": "application/json" },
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
      headers: { "content-type": "application/json" },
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
    await daemon.close();
    rmSync(repo, { recursive: true, force: true });
  }
});
