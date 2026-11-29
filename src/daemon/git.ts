import { execFileSync } from "node:child_process";

export interface GitSnapshot {
  git_sha: string;
  branch: string;
  dirty_files: string[];
  is_git_repo: boolean;
}

function runGit(repoPath: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function inspectGit(repoPath: string): GitSnapshot {
  const sha = runGit(repoPath, ["rev-parse", "--short", "HEAD"]);
  if (!sha) {
    return {
      git_sha: "no-git",
      branch: "unknown",
      dirty_files: [],
      is_git_repo: false,
    };
  }

  const branch = runGit(repoPath, ["branch", "--show-current"]) || "detached-head";
  const porcelain = runGit(repoPath, ["status", "--porcelain"]) || "";
  const dirty_files = porcelain
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[A-Z?]{1,2}\s+/, ""));

  return { git_sha: sha, branch, dirty_files, is_git_repo: true };
}

export function getChangedFilesSince(repoPath: string, baseSha: string): string[] | null {
  const diff = runGit(repoPath, ["diff", "--name-only", `${baseSha}..HEAD`]);
  if (diff === null) return null;
  return diff.split("\n").map((f) => f.trim()).filter(Boolean);
}