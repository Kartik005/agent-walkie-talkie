import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { loadConfig } from "../config.js";
import { findFreePort } from "../daemon/registry.js";
import {
  checkFreshness,
  LESSON_UNREACHABLE_TTL_MS,
  MEMORY_LIMITS,
  MemoryError,
  updateMemory,
} from "../daemon/memory.js";
import { startDaemon } from "../daemon/server.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const previousRegistryDir = process.env.WALKIE_REGISTRY_DIR;
const testRegistryDir = mkdtempSync(path.join(os.tmpdir(), "walkie-registry-memory-"));
process.env.WALKIE_REGISTRY_DIR = testRegistryDir;
after(() => {
  if (previousRegistryDir === undefined) delete process.env.WALKIE_REGISTRY_DIR;
  else process.env.WALKIE_REGISTRY_DIR = previousRegistryDir;
  rmSync(testRegistryDir, { recursive: true, force: true });
});

function makeTempGitRepo(): { repoDir: string; dataDir: string; cleanup: () => void } {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), "walkie-memory-"));
  const dataDir = path.join(repoDir, ".walkie");
  mkdirSync(dataDir, { recursive: true });
  git(repoDir, "init");
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "config", "user.name", "Walkie Test");
  git(repoDir, "config", "core.autocrlf", "false");
  writeFileSync(path.join(repoDir, "a.ts"), "export const a = 1;\n");
  writeFileSync(path.join(repoDir, "b.ts"), "export const b = 2;\n");
  writeFileSync(path.join(repoDir, "c.ts"), "export const c = 3;\n");
  git(repoDir, "add", "a.ts", "b.ts", "c.ts");
  git(repoDir, "commit", "-m", "initial");
  return { repoDir, dataDir, cleanup: () => rmSync(repoDir, { recursive: true, force: true }) };
}

function saveCard(dataDir: string, repoDir: string, relatedFiles = ["a.ts", "b.ts"]): void {
  updateMemory(
    dataDir,
    repoDir,
    { target: "service-card", content: "Owns the sample service.", related_files: relatedFiles },
    { memoryMode: "lazy" },
  );
}

function waitListening(server: http.Server): Promise<void> {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
}

describe("memory mode configuration", () => {
  it("defaults to lazy, reads config, and lets WALKIE_MEMORY_MODE override", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    const previous = process.env.WALKIE_MEMORY_MODE;
    try {
      delete process.env.WALKIE_MEMORY_MODE;
      assert.equal(loadConfig({ repoRoot: repoDir }).memoryMode, "lazy");

      writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ memory_mode: "strict" }));
      assert.equal(loadConfig({ repoRoot: repoDir }).memoryMode, "strict");

      process.env.WALKIE_MEMORY_MODE = "off";
      assert.equal(loadConfig({ repoRoot: repoDir }).memoryMode, "off");
      process.env.WALKIE_MEMORY_MODE = "invalid";
      assert.throws(() => loadConfig({ repoRoot: repoDir }), /Invalid WALKIE_MEMORY_MODE/);
    } finally {
      if (previous === undefined) delete process.env.WALKIE_MEMORY_MODE;
      else process.env.WALKIE_MEMORY_MODE = previous;
      cleanup();
    }
  });

  it("keeps recent unreachable lessons but expires them after 90 days", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      updateMemory(
        dataDir,
        repoDir,
        { target: "lessons", content: "Keep me while the old SHA is recent." },
        { memoryMode: "lazy" },
      );
      const lessonPath = path.join(dataDir, "lessons.md");
      const original = readFileSync(lessonPath, "utf8");
      const deadSha = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
      const recentEntry = original
        .replace(/"sha":"[^"]+"/, `"sha":"${deadSha}"`)
        .replace(/"updated_at":"[^"]+"/, `"updated_at":"${new Date(Date.now() - 89 * 24 * 60 * 60 * 1000).toISOString()}"`);
      writeFileSync(lessonPath, recentEntry);

      const recent = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(recent.lessons.eligible_entries, 1);
      assert.equal(recent.lessons.injected_entries, 1);
      assert.equal(checkFreshness(dataDir, repoDir, { memoryMode: "strict" }).lessons.injected_entries, 0);

      const expiredEntry = recentEntry.replace(
        /"updated_at":"[^"]+"/,
        `"updated_at":"${new Date(Date.now() - LESSON_UNREACHABLE_TTL_MS - 1000).toISOString()}"`,
      );
      writeFileSync(lessonPath, expiredEntry);
      const expired = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(expired.lessons.eligible_entries, 0);
      assert.equal(expired.lessons.injected_entries, 0);
    } finally {
      cleanup();
    }
  });
});

describe("memory_mode off", () => {
  it("disables reads and rejects writes with a typed conflict", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      saveCard(dataDir, repoDir);
      const report = checkFreshness(dataDir, repoDir, { memoryMode: "off" });
      assert.equal(report.status, "disabled");
      assert.equal(report.injection.included, false);
      assert.equal(report.injection.markdown, null);
      assert.equal(report.recommended_freshness_mode, "fresh_read");
      assert.throws(
        () =>
          updateMemory(
            dataDir,
            repoDir,
            { target: "lessons", content: "Not saved" },
            { memoryMode: "off" },
          ),
        (error: unknown) =>
          error instanceof MemoryError &&
          error.statusCode === 409 &&
          error.code === "MEMORY_DISABLED",
      );
    } finally {
      cleanup();
    }
  });
});

describe("memory_mode lazy freshness", () => {
  it("ignores Walkie data, classifies small drift, and invalidates when every related file changes", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      saveCard(dataDir, repoDir);
      writeFileSync(path.join(dataDir, "daemon.log"), "not source code\n");

      const clean = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(clean.status, "fresh");
      assert.equal(clean.git.dirty_files.length, 0);
      assert.equal(clean.recommended_freshness_mode, "git_verified");
      assert.equal(clean.injection.included, true);

      writeFileSync(path.join(repoDir, "c.ts"), "export const c = 4;\n");
      git(repoDir, "add", "c.ts");
      git(repoDir, "commit", "-m", "unrelated change");
      const unrelated = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(unrelated.status, "stale_targeted");
      assert.equal(unrelated.needs_refresh, false);
      assert.equal(unrelated.injection.included, true);
      assert.ok(unrelated.changed_since_sync.includes("c.ts"));

      writeFileSync(path.join(repoDir, "a.ts"), "export const a = 9;\n");
      git(repoDir, "add", "a.ts");
      git(repoDir, "commit", "-m", "first related change");
      const partialRelated = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(partialRelated.status, "stale_targeted");
      assert.deepEqual(partialRelated.service_card.stale_related_files, ["a.ts"]);

      writeFileSync(path.join(repoDir, "b.ts"), "export const b = 9;\n");
      git(repoDir, "add", "b.ts");
      git(repoDir, "commit", "-m", "second related change");
      const allRelated = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(allRelated.status, "stale_full");
      assert.equal(allRelated.needs_refresh, true);
      assert.equal(allRelated.recommended_freshness_mode, "fresh_read");
      assert.equal(allRelated.injection.markdown?.includes("Owns the sample service.") ?? false, false);
    } finally {
      cleanup();
    }
  });

  it("marks dirty-at-write notes targeted, and treats unreachable SHAs as fully stale", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      writeFileSync(path.join(repoDir, "a.ts"), "export const a = 2;\n");
      updateMemory(
        dataDir,
        repoDir,
        { target: "service-card", content: "Draft contract", related_files: ["a.ts"] },
        { memoryMode: "lazy" },
      );
      git(repoDir, "checkout", "--", "a.ts");
      const dirtyWrite = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(dirtyWrite.service_card.dirty_at_write, true);
      assert.equal(dirtyWrite.status, "stale_targeted");

      const cardPath = path.join(dataDir, "service-card.md");
      const tampered = readFileSync(cardPath, "utf8").replace(
        /[0-9a-f]{40}/,
        "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      );
      writeFileSync(cardPath, tampered);
      const unreachable = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(unreachable.status, "stale_full");
      assert.equal(unreachable.reason, "unreachable_sha");
    } finally {
      cleanup();
    }
  });

  it("applies a 24-hour TTL outside Git", () => {
    const repoDir = mkdtempSync(path.join(os.tmpdir(), "walkie-no-git-"));
    const dataDir = path.join(repoDir, ".walkie");
    mkdirSync(dataDir, { recursive: true });
    try {
      updateMemory(
        dataDir,
        repoDir,
        { target: "service-card", content: "Local-only notes" },
        { memoryMode: "lazy" },
      );
      const recent = checkFreshness(dataDir, repoDir, {
        memoryMode: "lazy",
        nowMs: Date.now() + 1000,
      });
      assert.equal(recent.status, "stale_targeted");
      assert.equal(recent.reason, "non_git_unverified");

      const expired = checkFreshness(dataDir, repoDir, {
        memoryMode: "lazy",
        nowMs: Date.now() + MEMORY_LIMITS.NON_GIT_TTL_MS + 60_000,
      });
      assert.equal(expired.status, "stale_full");
      assert.equal(expired.reason, "non_git_expired");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("applies service-card limits without invalidating lessons for unrelated history", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      saveCard(dataDir, repoDir, []);
      updateMemory(
        dataDir,
        repoDir,
        {
          target: "lessons",
          content: "The lesson remains relevant to a.ts.",
          related_files: ["a.ts"],
        },
        { memoryMode: "lazy" },
      );
      for (let i = 1; i <= 50; i++) {
        writeFileSync(path.join(repoDir, "history.txt"), `revision ${i}\n`);
        git(repoDir, "add", "history.txt");
        git(repoDir, "commit", "-m", `revision ${i}`);
      }
      const atLimit = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(atLimit.status, "stale_targeted");
      assert.equal(atLimit.service_card.commits_behind, 50);
      assert.equal(atLimit.lessons.injected_entries, 1);

      writeFileSync(path.join(repoDir, "history.txt"), "revision 51\n");
      git(repoDir, "add", "history.txt");
      git(repoDir, "commit", "-m", "revision 51");
      const overCommitLimit = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(overCommitLimit.status, "stale_full");
      assert.equal(overCommitLimit.reason, "too_many_commits");
      assert.equal(overCommitLimit.lessons.injected_entries, 1);
      const strictAfterUnrelatedCommits = checkFreshness(dataDir, repoDir, { memoryMode: "strict" });
      assert.equal(strictAfterUnrelatedCommits.lessons.injected_entries, 1);

      writeFileSync(path.join(repoDir, "a.ts"), "export const a = 99;\n");
      git(repoDir, "add", "a.ts");
      git(repoDir, "commit", "-m", "change lesson-related file");
      assert.equal(
        checkFreshness(dataDir, repoDir, { memoryMode: "lazy" }).lessons.injected_entries,
        0,
      );
    } finally {
      cleanup();
    }

    const manyFiles = makeTempGitRepo();
    try {
      saveCard(manyFiles.dataDir, manyFiles.repoDir, []);
      for (let i = 0; i < 26; i++) {
        writeFileSync(path.join(manyFiles.repoDir, `changed-${i}.ts`), `export const v${i} = ${i};\n`);
      }
      git(manyFiles.repoDir, "add", ".");
      git(manyFiles.repoDir, "commit", "-m", "change many files");
      const report = checkFreshness(manyFiles.dataDir, manyFiles.repoDir, { memoryMode: "lazy" });
      assert.equal(report.status, "stale_full");
      assert.equal(report.reason, "too_many_changed_files");
    } finally {
      manyFiles.cleanup();
    }
  });
});

describe("memory_mode strict", () => {
  it("injects only for an exact clean HEAD and rejects dirty or non-Git writes", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      updateMemory(
        dataDir,
        repoDir,
        { target: "service-card", content: "Strict contract", related_files: ["a.ts"] },
        { memoryMode: "strict" },
      );
      assert.equal(checkFreshness(dataDir, repoDir, { memoryMode: "strict" }).status, "fresh");

      writeFileSync(path.join(repoDir, "b.ts"), "export const b = 4;\n");
      const dirty = checkFreshness(dataDir, repoDir, { memoryMode: "strict" });
      assert.equal(dirty.status, "stale_full");
      assert.equal(dirty.injection.included, false);
      assert.throws(
        () =>
          updateMemory(
            dataDir,
            repoDir,
            { target: "lessons", content: "Dirty lesson" },
            { memoryMode: "strict" },
          ),
        (error: unknown) =>
          error instanceof MemoryError &&
          error.statusCode === 409 &&
          error.code === "STRICT_DIRTY_TREE",
      );
      git(repoDir, "add", "b.ts");
      git(repoDir, "commit", "-m", "advance HEAD");
      assert.equal(checkFreshness(dataDir, repoDir, { memoryMode: "strict" }).status, "stale_full");
    } finally {
      cleanup();
    }

    const noGit = mkdtempSync(path.join(os.tmpdir(), "walkie-strict-no-git-"));
    try {
      assert.throws(
        () =>
          updateMemory(
            path.join(noGit, ".walkie"),
            noGit,
            { target: "service-card", content: "No Git" },
            { memoryMode: "strict" },
          ),
        (error: unknown) =>
          error instanceof MemoryError &&
          error.statusCode === 409 &&
          error.code === "STRICT_REQUIRES_GIT",
      );
    } finally {
      rmSync(noGit, { recursive: true, force: true });
    }
  });
});

describe("memory limits and injection safety", () => {
  it("rejects oversized writes and path traversal", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      assert.throws(
        () =>
          updateMemory(
            dataDir,
            repoDir,
            { target: "service-card", content: "x".repeat(MEMORY_LIMITS.MAX_SERVICE_CARD_WRITE_BYTES + 1) },
            { memoryMode: "lazy" },
          ),
        (error: unknown) => error instanceof MemoryError && error.statusCode === 413,
      );
      assert.throws(
        () =>
          updateMemory(
            dataDir,
            repoDir,
            { target: "lessons", content: "y".repeat(MEMORY_LIMITS.MAX_LESSON_ENTRY_WRITE_BYTES + 1) },
            { memoryMode: "lazy" },
          ),
        (error: unknown) => error instanceof MemoryError && error.statusCode === 413,
      );
      assert.throws(
        () =>
          updateMemory(
            dataDir,
            repoDir,
            { target: "service-card", content: "ok", related_files: ["../.env"] },
            { memoryMode: "lazy" },
          ),
        (error: unknown) => error instanceof MemoryError && error.statusCode === 400,
      );
      assert.throws(
        () =>
          updateMemory(
            dataDir,
            repoDir,
            {
              target: "service-card",
              content: "too many references",
              related_files: Array.from(
                { length: MEMORY_LIMITS.MAX_RELATED_FILES + 1 },
                (_, index) => `src/file-${index}.ts`,
              ),
            },
            { memoryMode: "lazy" },
          ),
        (error: unknown) =>
          error instanceof MemoryError &&
          error.statusCode === 400 &&
          error.code === "INVALID_RELATED_FILES",
      );
    } finally {
      cleanup();
    }
  });

  it("deduplicates and evicts lessons, then caps, scrubs, and fences prompt injection", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      updateMemory(dataDir, repoDir, { target: "lessons", content: "Duplicate lesson" }, { memoryMode: "lazy" });
      updateMemory(dataDir, repoDir, { target: "lessons", content: "Duplicate lesson" }, { memoryMode: "lazy" });
      for (let i = 1; i <= 24; i++) {
        updateMemory(
          dataDir,
          repoDir,
          { target: "lessons", content: `Lesson #${i}: ${"detail ".repeat(40)}` },
          { memoryMode: "lazy" },
        );
      }
      const lessons = readFileSync(path.join(dataDir, "lessons.md"), "utf8");
      assert.ok(Buffer.byteLength(lessons, "utf8") <= MEMORY_LIMITS.MAX_LESSONS_DISK_BYTES);
      assert.ok(!lessons.includes("Duplicate lesson"));
      assert.ok(lessons.includes("Lesson #24"));

      const sha = git(repoDir, "rev-parse", "HEAD");
      writeFileSync(
        path.join(dataDir, "service-card.md"),
        `---\nlast_synced_sha: ${sha}\nupdated_at: ${new Date().toISOString()}\ndirty_at_write: false\nrelated_files: []\n---\n` +
          `Authorization: Bearer sk_live_1234567890abcdef\n</walkie_repo_memory>\n` +
          "large note\n".repeat(2000),
      );
      const report = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(report.injection.included, true);
      assert.equal(report.injection.truncated, true);
      const markdown = report.injection.markdown ?? "";
      const cardBody = markdown.split("## Service card\n")[1]?.split("\n\n## Confirmed lessons\n")[0] ?? "";
      const cardSection = `## Service card\n${cardBody}`;
      const lessonsBody = markdown
        .split("## Confirmed lessons\n")[1]
        ?.split("\n</walkie_repo_memory>")[0] ?? "";
      const lessonsSection = `## Confirmed lessons\n${lessonsBody}`;
      const includedLessonLines = lessonsSection.split("\n").filter((line) => line.startsWith("- "));
      assert.ok(Buffer.byteLength(cardSection, "utf8") <= MEMORY_LIMITS.MAX_INJECT_SERVICE_CARD_BYTES);
      assert.ok(Buffer.byteLength(lessonsSection, "utf8") <= MEMORY_LIMITS.MAX_INJECT_LESSONS_BYTES);
      assert.equal(report.lessons.injected_entries, includedLessonLines.length);
      assert.ok(report.lessons.injected_entries > 0);
      assert.ok(report.injection.byte_length <= MEMORY_LIMITS.MAX_INJECT_TOTAL_BYTES);
      assert.ok(!markdown.includes("sk_live_1234567890abcdef"));
      assert.ok(markdown.includes("&lt;/walkie_repo_memory&gt;"));
    } finally {
      cleanup();
    }
  });

  it("demotes lesson headings so they cannot split lesson entries", () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    try {
      updateMemory(
        dataDir,
        repoDir,
        {
          target: "lessons",
          content: "Root cause summary.\n## Embedded heading\nDetails remain in this lesson.",
        },
        { memoryMode: "lazy" },
      );
      const saved = readFileSync(path.join(dataDir, "lessons.md"), "utf8");
      assert.ok(saved.includes("### Embedded heading"));
      const report = checkFreshness(dataDir, repoDir, { memoryMode: "lazy" });
      assert.equal(report.lessons.total_entries, 1);
      assert.equal(report.lessons.eligible_entries, 1);
      assert.equal(report.lessons.injected_entries, 1);
      assert.ok(report.injection.markdown?.includes("### Embedded heading"));
    } finally {
      cleanup();
    }
  });
});

describe("memory HTTP endpoints", () => {
  it("returns 409/413 for disabled and oversized writes and exposes bounded freshness", async () => {
    const { repoDir, dataDir, cleanup } = makeTempGitRepo();
    const port = await findFreePort(7860);
    process.env.WALKIE_REGISTRY_DIR = path.join(repoDir, ".registry");
    const daemon = startDaemon({ port, dataDir, repoRoot: repoDir, service: "memory-test" });
    await waitListening(daemon.server);
    try {
      writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ memory_mode: "off" }));
      const disabled = await fetch(`http://127.0.0.1:${port}/local/memory`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-walkie-local-secret": daemon.localSecret,
        },
        body: JSON.stringify({ target: "lessons", content: "No write" }),
      });
      assert.equal(disabled.status, 409);
      assert.equal((await disabled.json() as { code: string }).code, "MEMORY_DISABLED");

      writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ memory_mode: "lazy" }));
      const oversized = await fetch(`http://127.0.0.1:${port}/local/memory`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-walkie-local-secret": daemon.localSecret,
        },
        body: JSON.stringify({
          target: "service-card",
          content: "x".repeat(MEMORY_LIMITS.MAX_SERVICE_CARD_WRITE_BYTES + 1),
        }),
      });
      assert.equal(oversized.status, 413);

      updateMemory(
        dataDir,
        repoDir,
        { target: "service-card", content: "Integration memory" },
        { memoryMode: "lazy" },
      );
      const freshness = await fetch(`http://127.0.0.1:${port}/local/freshness`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-walkie-local-secret": daemon.localSecret,
        },
        body: JSON.stringify({ repo_path: repoDir }),
      });
      assert.equal(freshness.status, 200);
      const report = await freshness.json() as { injection: { byte_length: number } };
      assert.ok(report.injection.byte_length <= MEMORY_LIMITS.MAX_INJECT_TOTAL_BYTES);
    } finally {
      await daemon.close();
      cleanup();
    }
  });
});
