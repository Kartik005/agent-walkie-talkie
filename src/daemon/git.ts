import { execFileSync } from "node:child_process";
import path from "node:path";

export interface GitSnapshot {
  git_sha: string;
  head_sha: string;
  branch: string;
  dirty_files: string[];
  is_git_repo: boolean;
}

function runGit(repoPath: string, args: string[], trimOutput = true): string | null {
  try {
    const resolvedRepoPath = path.resolve(repoPath || process.cwd());
    const output = execFileSync("git", ["-C", resolvedRepoPath, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return trimOutput ? output.trim() : output;
  } catch {
    return null;
  }
}

function normalizeGitPath(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function inspectGit(repoPath: string, ignoredPaths: string[] = [".walkie"]): GitSnapshot {
  const headSha = runGit(repoPath, ["rev-parse", "HEAD"]);
  if (!headSha) {
    return {
      git_sha: "no-git",
      head_sha: "no-git",
      branch: "unknown",
      dirty_files: [],
      is_git_repo: false,
    };
  }

  const sha = runGit(repoPath, ["rev-parse", "--short", "HEAD"]) ?? headSha.slice(0, 7);
  const branch = runGit(repoPath, ["branch", "--show-current"]) || "detached-head";
  const porcelain =
    runGit(repoPath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], false) || "";
  const ignored = ignoredPaths
    .map(normalizeGitPath)
    .filter((entry) => entry && entry !== ".");
  const statusEntries = porcelain.split("\0").filter(Boolean);
  const dirtyFiles: string[] = [];
  for (let index = 0; index < statusEntries.length; index++) {
    const entry = statusEntries[index];
    const status = entry.slice(0, 2);
    dirtyFiles.push(normalizeGitPath(entry.slice(3)));
    if (status.includes("R") || status.includes("C")) {
      const previousPath = statusEntries[++index];
      if (previousPath) dirtyFiles.push(normalizeGitPath(previousPath));
    }
  }
  const allDirtyFiles = dirtyFiles.filter(
    (file) => !ignored.some((entry) => file === entry || file.startsWith(`${entry}/`)),
  );
  const dirty_files =
    allDirtyFiles.length > 50
      ? [...allDirtyFiles.slice(0, 50), `... (+${allDirtyFiles.length - 50} more)`]
      : allDirtyFiles;

  return { git_sha: sha, head_sha: headSha, branch, dirty_files, is_git_repo: true };
}

export function getChangedFilesSince(repoPath: string, baseSha: string): string[] | null {
  const isAncestor = runGit(repoPath, ["merge-base", "--is-ancestor", baseSha, "HEAD"]);
  if (isAncestor === null) return null;
  const diff = runGit(repoPath, ["diff", "--name-only", "--no-renames", `${baseSha}..HEAD`]);
  if (diff === null) return null;
  return [...new Set(diff.split("\n").map(normalizeGitPath).filter(Boolean))];
}

export function getCommitCountSince(repoPath: string, baseSha: string): number | null {
  const count = runGit(repoPath, ["rev-list", "--count", `${baseSha}..HEAD`]);
  if (count === null || !/^\d+$/.test(count)) return null;
  return Number(count);
}