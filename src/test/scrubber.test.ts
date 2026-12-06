import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../config.js";
import { EnvelopeSchema } from "../protocol/schema.js";
import { scrubText } from "../protocol/scrubber.js";

test("scrubber redacts prefixed .env secrets without breaking on non-secrets", () => {
  const input = [
    "DB_PASSWORD=hunter22",
    "JWT_SECRET=superjwt123",
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI123",
  ].join("\n");

  const res = scrubText(input);
  assert.equal(res.count, 3);
  assert.equal(
    res.text,
    [
      "DB_PASSWORD=[REDACTED:secret]",
      "JWT_SECRET=[REDACTED:secret]",
      "AWS_SECRET_ACCESS_KEY=[REDACTED:secret]",
    ].join("\n"),
  );
});

test("scrubber does not cross newlines after empty key assignments", () => {
  const untouched = scrubText("API_KEY=\nUSER=kartik");
  assert.equal(untouched.count, 0);
  assert.equal(untouched.text, "API_KEY=\nUSER=kartik");

  const nextSecret = scrubText("API_KEY=\nSECRET=myval123");
  assert.equal(nextSecret.count, 1);
  assert.equal(nextSecret.text, "API_KEY=\nSECRET=[REDACTED:secret]");
});

test("scrubber redacts quoted secret values containing spaces", () => {
  const res = scrubText('secret="my super secret"\npassword=\'another long secret\'');
  assert.equal(res.count, 2);
  assert.equal(res.text, 'secret="[REDACTED:secret]"\npassword=\'[REDACTED:secret]\'');
});

test("scrubber matches URI password up to the last @ before the host", () => {
  const res = scrubText("postgres://user:p@ss@host/db contact bob@example.com");
  assert.equal(res.count, 1);
  assert.equal(res.text, "postgres://user:[REDACTED:db_password]@host/db contact bob@example.com");
});

test("scrubber redacts github_pat_ tokens", () => {
  const res = scrubText("token github_pat_11ABCDEFG_0123456789abcdef");
  assert.equal(res.count, 1);
  assert.equal(res.text, "token [REDACTED:api_key]");
});

test("scrubber passes already-redacted markers through unchanged with count 0", () => {
  const input = [
    "Authorization: Bearer [REDACTED:auth_token]",
    "postgres://user:[REDACTED:db_password]@host/db",
    'secret="[REDACTED:secret]"',
    "DB_PASSWORD=[REDACTED:secret]",
  ].join("\n");

  const res = scrubText(input);
  assert.equal(res.count, 0);
  assert.equal(res.text, input);
});

test("loadConfig ignores legacy dials and default_dials keys gracefully", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-legacy-dials-"));
  const dataDir = path.join(repo, ".walkie");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    path.join(dataDir, "config.json"),
    JSON.stringify({
      port: 6799,
      max_turns: 11,
      memory_mode: "off",
      dials: { disclosure: 8, trust: 9 },
      default_dials: { disclosure: 4, trust: 4, autonomy: 4, instrumentation: 3 },
    }),
    "utf8",
  );

  try {
    const cfg = loadConfig({ repoRoot: repo });
    assert.deepEqual(cfg, { port: 6799, maxTurns: 11, memoryMode: "off" });

    const parsed = EnvelopeSchema.parse({
      protocol: "walkie/1.0",
      message_id: "msg_legacy",
      thread_id: "thr_legacy",
      topic: "compat",
      timestamp: new Date().toISOString(),
      turn: 1,
      max_turns: 16,
      intent: "INTRO",
      sender: {
        agent_id: "dev@svc:main",
        service: "svc",
        branch: "main",
        model: "test",
        effort: "medium",
        git_sha: "abc1234",
        dials: { disclosure: 4 },
      },
      freshness: { mode: "fresh_read", files_checked: [] },
      body: { summary: "hi", details: "", claims: [], ask: null },
    });
    assert.equal("dials" in parsed.sender, false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
