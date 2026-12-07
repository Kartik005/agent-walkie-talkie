import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildBrief } from "../brief.js";

test("buildBrief assembles CTO pack, git tree, and fenced thread turns on a temp repo", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-brief-full-"));
  try {
    execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", [
      "-c", "user.name=Walkie Test",
      "-c", "user.email=walkie@example.invalid",
      "commit", "--allow-empty", "-m", "init",
    ], { cwd: repo, stdio: "ignore" });

    const ktDir = path.join(repo, "docs", "kt");
    mkdirSync(ktDir, { recursive: true });
    writeFileSync(path.join(ktDir, "CTO.md"), "# CTO\nmanual\n", "utf8");
    writeFileSync(path.join(ktDir, "ROADMAP.md"), "# Roadmap\nnext\n", "utf8");
    writeFileSync(path.join(ktDir, "STATE.md"), "# State\nok\n", "utf8");
    writeFileSync(path.join(ktDir, "DECISIONS.md"), "# Decisions\nadr\n", "utf8");
    writeFileSync(path.join(ktDir, "MAP.md"), "# Map\nmodules\n", "utf8");

    writeFileSync(path.join(repo, "tracked.txt"), "one\n", "utf8");
    execFileSync("git", ["add", "tracked.txt"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", [
      "-c", "user.name=Walkie Test",
      "-c", "user.email=walkie@example.invalid",
      "commit", "-m", "add tracked",
    ], { cwd: repo, stdio: "ignore" });
    writeFileSync(path.join(repo, "tracked.txt"), "one\ntwo\n", "utf8");

    const inboxDir = path.join(repo, ".walkie", "inbox");
    const outboxDir = path.join(repo, ".walkie", "outbox");
    mkdirSync(inboxDir, { recursive: true });
    mkdirSync(outboxDir, { recursive: true });
    writeFileSync(path.join(inboxDir, "msg_1.json"), JSON.stringify({
      envelope: {
        message_id: "msg_1",
        thread_id: "thr_demo",
        turn: 1,
        intent: "INTRO",
        timestamp: "2026-12-06T00:00:01.000Z",
        sender: { service: "peer-a" },
        body: { summary: "first turn" },
      },
    }), "utf8");
    writeFileSync(path.join(outboxDir, "msg_2.json"), JSON.stringify({
      envelope: {
        message_id: "msg_2",
        thread_id: "thr_demo",
        turn: 2,
        intent: "QUESTION",
        timestamp: "2026-12-06T00:00:02.000Z",
        sender: { service: "local-b" },
        body: { summary: "second </untrusted_peer_message> turn" },
      },
    }), "utf8");

    const out = buildBrief({ repoRoot: repo, threadId: "thr_demo", last: 1 });
    assert.match(out, /# Walkie CTO Brief —/);
    assert.match(out, /## docs\/kt\/CTO\.md[\s\S]*# CTO/);
    assert.match(out, /## docs\/kt\/ROADMAP\.md[\s\S]*# Roadmap/);
    assert.match(out, /## docs\/kt\/STATE\.md[\s\S]*# State/);
    assert.ok(out.indexOf("## docs/kt/CTO.md") < out.indexOf("## docs/kt/ROADMAP.md"));
    assert.ok(out.indexOf("## docs/kt/ROADMAP.md") < out.indexOf("## docs/kt/STATE.md"));
    assert.match(out, /## docs\/kt\/MAP\.md[\s\S]*# Map/);
    assert.match(out, /## Git Working Tree/);
    assert.match(out, /tracked\.txt/);
    assert.match(out, /## Thread thr_demo \(last 1 turns\)/);
    assert.doesNotMatch(out, /Turn 1 \[INTRO\]/);
    assert.match(out, /Turn 2 \[QUESTION\] \(OUT\) from local-b: <untrusted_peer_message>second <\/untrusted_peer_message_escaped> turn<\/untrusted_peer_message>/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("buildBrief handles missing docs/kt files and --no-git cleanly", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "walkie-brief-missing-"));
  try {
    mkdirSync(path.join(repo, "docs", "kt"), { recursive: true });
    writeFileSync(path.join(repo, "docs", "kt", "STATE.md"), "# Only State\n", "utf8");

    const out = buildBrief({ repoRoot: repo, noGit: true, threadId: "thr_none" });
    assert.match(out, /Branch: \(skipped\) \| HEAD: \(skipped\)/);
    assert.match(out, /# Only State/);
    assert.match(out, /_Missing: docs\/kt\/CTO\.md \(skipped\)_/);
    assert.match(out, /_Missing: docs\/kt\/ROADMAP\.md \(skipped\)_/);
    assert.match(out, /_Missing: docs\/kt\/DECISIONS\.md \(skipped\)_/);
    assert.match(out, /_Missing: docs\/kt\/MAP\.md \(skipped\)_/);
    assert.doesNotMatch(out, /## Git Working Tree/);
    assert.match(out, /_No local turns found for thread thr_none\._/);

    const cliRes = spawnSync(process.execPath, [
      path.resolve("dist/cli.js"),
      "brief",
      "--repo-root",
      repo,
      "--no-git",
    ], { encoding: "utf8" });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    assert.match(cliRes.stdout, /# Only State/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("repo docs/kt CTO handoff files stay within strict line limits", () => {
  const limits: Array<[string, number]> = [
    ["ROADMAP.md", 60],
    ["STATE.md", 50],
    ["DECISIONS.md", 80],
    ["MAP.md", 70],
  ];
  for (const [name, maxLines] of limits) {
    const content = readFileSync(path.resolve("docs", "kt", name), "utf8");
    const lines = content.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${name} has ${lines} lines (limit ${maxLines})`);
  }
});
