import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { getChangedFilesSince, inspectGit, type GitSnapshot } from "./git.js";

export interface FreshnessReport {
  git: GitSnapshot;
  last_synced_sha: string | null;
  changed_since_sync: string[];
  needs_refresh: boolean;
  service_card: string | null;
  lessons: string | null;
}

function readIfExists(filePath: string): string | null {
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
}

function extractLastSyncedSha(markdown: string | null): string | null {
  if (!markdown) return null;
  const match = markdown.match(/^last_synced_sha:\s*([^\s]+)$/m);
  return match ? match[1].trim() : null;
}

export function checkFreshness(repoPath: string): FreshnessReport {
  const git = inspectGit(repoPath);
  const walkieDir = path.join(repoPath, ".walkie");
  const serviceCard = readIfExists(path.join(walkieDir, "service-card.md"));
  const lessons = readIfExists(path.join(walkieDir, "lessons.md"));
  const lastSyncedSha = extractLastSyncedSha(serviceCard);

  const changedSet = new Set<string>(git.dirty_files);
  let needsRefresh = !serviceCard;

  if (git.is_git_repo && lastSyncedSha && lastSyncedSha !== "no-git") {
    const diffFiles = getChangedFilesSince(repoPath, lastSyncedSha);
    if (diffFiles === null) {
      // SHA no longer reachable (e.g. rebase/force-push) -> force refresh
      needsRefresh = true;
    } else {
      for (const f of diffFiles) changedSet.add(f);
      if (changedSet.size > 0) needsRefresh = true;
    }
  } else if (git.dirty_files.length > 0) {
    needsRefresh = true;
  }

  return {
    git,
    last_synced_sha: lastSyncedSha,
    changed_since_sync: Array.from(changedSet),
    needs_refresh: needsRefresh,
    service_card: serviceCard,
    lessons,
  };
}

export function updateMemory(
  repoPath: string,
  target: "service-card" | "lessons",
  content: string,
  relatedFiles: string[] = []
): { file: string; git_sha: string } {
  const git = inspectGit(repoPath);
  const walkieDir = path.join(repoPath, ".walkie");
  mkdirSync(walkieDir, { recursive: true });

  const now = new Date().toISOString();

  if (target === "service-card") {
    const file = path.join(walkieDir, "service-card.md");
    const frontmatter = [
      "---",
      `last_synced_sha: ${git.git_sha}`,
      `branch: ${git.branch}`,
      `updated_at: ${now}`,
      `related_files: [${relatedFiles.join(", ")}]`,
      "---",
      "",
    ].join("\n");
    writeFileSync(file, `${frontmatter}${content.trim()}\n`, "utf8");
    return { file, git_sha: git.git_sha };
  }

  const file = path.join(walkieDir, "lessons.md");
  const entry = [
    `\n## ${now.slice(0, 10)} — sha: \`${git.git_sha}\` (branch: \`${git.branch}\`)`,
    relatedFiles.length ? `**Files:** ${relatedFiles.join(", ")}` : null,
    "",
    content.trim(),
    "",
  ]
    .filter((line) => line !== null)
    .join("\n");

  appendFileSync(file, entry, "utf8");
  return { file, git_sha: git.git_sha };
}