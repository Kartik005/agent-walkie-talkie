import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scrubText } from "../protocol/scrubber.js";
import type { MemoryMode } from "../config.js";
import { getChangedFilesSince, getCommitCountSince, inspectGit, type GitSnapshot } from "./git.js";

export const MAX_RELATED_FILES = 20;

export const MEMORY_LIMITS = {
  MAX_SERVICE_CARD_WRITE_BYTES: 4 * 1024,
  MAX_LESSON_ENTRY_WRITE_BYTES: 1024,
  MAX_LESSON_ENTRIES: 20,
  MAX_LESSONS_DISK_BYTES: 16 * 1024,
  MAX_INJECT_TOTAL_BYTES: 6 * 1024,
  MAX_INJECT_SERVICE_CARD_BYTES: 3 * 1024,
  MAX_INJECT_LESSONS_BYTES: 2.5 * 1024,
  MAX_INJECT_LESSONS_COUNT: 5,
  MAX_RELATED_FILES,
  MAX_COMMITS_BEHIND: 50,
  MAX_CHANGED_FILES: 25,
  NON_GIT_TTL_MS: 24 * 60 * 60 * 1000,
} as const;

export const LESSON_UNREACHABLE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export type FreshnessStatus = "disabled" | "empty" | "fresh" | "stale_targeted" | "stale_full";

export class MemoryError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "MemoryError";
  }
}

export interface FreshnessReport {
  mode: MemoryMode;
  status: FreshnessStatus;
  reason: string;
  needs_refresh: boolean;
  recommended_freshness_mode: "git_verified" | "targeted_refresh" | "fresh_read";
  changed_since_sync: string[];
  git: {
    is_git_repo: boolean;
    head_sha: string;
    short_sha: string;
    branch: string;
    dirty_files: string[];
  };
  service_card: {
    exists: boolean;
    last_synced_sha: string | null;
    updated_at: string | null;
    dirty_at_write: boolean;
    related_files: string[];
    stale_related_files: string[];
    commits_behind: number;
    changed_files: string[];
  };
  lessons: {
    total_entries: number;
    eligible_entries: number;
    injected_entries: number;
  };
  injection: {
    included: boolean;
    byte_length: number;
    truncated: boolean;
    markdown: string | null;
  };
}

export interface UpdateMemoryInput {
  target: "service-card" | "lessons";
  content: string;
  related_files?: string[];
}

interface MemoryOptions {
  memoryMode: MemoryMode;
  nowMs?: number;
}

interface NoteMetadata {
  sha: string | null;
  updatedAt: string | null;
  dirtyAtWrite: boolean;
  relatedFiles: string[];
}

interface LessonEntry {
  markdown: string;
  body: string;
  metadata: NoteMetadata;
}

interface Assessment {
  status: "fresh" | "stale_targeted" | "stale_full";
  reason: string;
  changedFiles: string[];
  staleRelatedFiles: string[];
  commitsBehind: number;
}

function readIfExists(filePath: string): string | null {
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
}

function parseFrontmatter(markdown: string): string {
  return markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? "";
}

function frontmatterValue(frontmatter: string, key: string): string | null {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return frontmatter.match(new RegExp(`^${escapedKey}:\\s*(.*?)\\s*$`, "m"))?.[1] ?? null;
}

function parseRelatedFiles(raw: string | null): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((value): value is string => typeof value === "string").map(normalizeFile);
      }
    } catch {
      // Fall through to the legacy comma-separated format.
    }
  }
  return trimmed
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((file) => normalizeFile(file.trim().replace(/^["']|["']$/g, "")))
    .filter(Boolean);
}

function normalizeFile(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

function metadataFromServiceCard(markdown: string | null): NoteMetadata {
  const frontmatter = markdown ? parseFrontmatter(markdown) : "";
  const dirtyAtWrite = frontmatterValue(frontmatter, "dirty_at_write") === "true";
  return {
    sha: frontmatterValue(frontmatter, "last_synced_sha"),
    updatedAt: frontmatterValue(frontmatter, "updated_at"),
    dirtyAtWrite,
    relatedFiles: parseRelatedFiles(frontmatterValue(frontmatter, "related_files")),
  };
}

function bodyFromServiceCard(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim();
}

function parseLessons(markdown: string | null): LessonEntry[] {
  if (!markdown?.trim()) return [];
  return markdown
    .split(/(?=^## )/m)
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("## "))
    .map((entry) => {
      const metadataText = entry.match(/^<!-- walkie-lesson: (.+) -->$/m)?.[1];
      let metadata: NoteMetadata = {
        sha: null,
        updatedAt: null,
        dirtyAtWrite: false,
        relatedFiles: [],
      };
      if (metadataText) {
        try {
          const parsed = JSON.parse(metadataText) as {
            sha?: unknown;
            updated_at?: unknown;
            dirty_at_write?: unknown;
            related_files?: unknown;
          };
          metadata = {
            sha: typeof parsed.sha === "string" ? parsed.sha : null,
            updatedAt: typeof parsed.updated_at === "string" ? parsed.updated_at : null,
            dirtyAtWrite: parsed.dirty_at_write === true,
            relatedFiles: Array.isArray(parsed.related_files)
              ? parsed.related_files.filter((file): file is string => typeof file === "string").map(normalizeFile)
              : [],
          };
        } catch {
          // Legacy or malformed entries remain on disk but are not injected.
        }
      }
      const body = entry.replace(/^## .*?(?:\r?\n|$)/, "").replace(/^<!-- walkie-lesson: .*? -->\s*/m, "").trim();
      return { markdown: entry, body, metadata };
    });
}

function ignoredDataPath(dataDir: string, repoPath: string): string[] {
  const relative = path.relative(repoPath, dataDir);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return [".walkie"];
  return [normalizeFile(relative)];
}

function getSnapshot(dataDir: string, repoPath: string): GitSnapshot {
  return inspectGit(repoPath, ignoredDataPath(dataDir, repoPath));
}

function uniqueFiles(files: string[]): string[] {
  return [...new Set(files.map(normalizeFile).filter(Boolean))].sort();
}

function assessNote(
  metadata: NoteMetadata,
  git: GitSnapshot,
  repoPath: string,
  nowMs: number,
  mode: MemoryMode,
): Assessment {
  if (!git.is_git_repo) {
    if (mode === "strict") {
      return { status: "stale_full", reason: "strict_requires_git", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
    }
    const updatedMs = metadata.updatedAt ? Date.parse(metadata.updatedAt) : Number.NaN;
    if (!Number.isFinite(updatedMs)) {
      return { status: "stale_full", reason: "non_git_expired", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
    }
    if (nowMs - updatedMs > MEMORY_LIMITS.NON_GIT_TTL_MS) {
      return { status: "stale_full", reason: "non_git_expired", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
    }
    return {
      status: "stale_targeted",
      reason: "non_git_unverified",
      changedFiles: [],
      staleRelatedFiles: [],
      commitsBehind: 0,
    };
  }

  if (!metadata.sha || metadata.sha === "no-git") {
    return { status: "stale_full", reason: "missing_sha", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
  }

  const committedChanges = getChangedFilesSince(repoPath, metadata.sha);
  const commitsBehind = getCommitCountSince(repoPath, metadata.sha);
  if (committedChanges === null || commitsBehind === null) {
    return { status: "stale_full", reason: "unreachable_sha", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
  }

  const changedFiles = uniqueFiles([...committedChanges, ...git.dirty_files]);
  const staleRelatedFiles = metadata.relatedFiles.filter((file) => changedFiles.includes(file));

  if (mode === "strict") {
    if (git.dirty_files.length > 0) {
      return { status: "stale_full", reason: "strict_dirty_tree", changedFiles, staleRelatedFiles, commitsBehind };
    }
    if (metadata.dirtyAtWrite) {
      return { status: "stale_full", reason: "strict_dirty_at_write", changedFiles, staleRelatedFiles, commitsBehind };
    }
    if (metadata.sha !== git.head_sha) {
      return { status: "stale_full", reason: "strict_head_mismatch", changedFiles, staleRelatedFiles, commitsBehind };
    }
    return { status: "fresh", reason: "exact_clean_head", changedFiles, staleRelatedFiles, commitsBehind };
  }

  if (commitsBehind > MEMORY_LIMITS.MAX_COMMITS_BEHIND) {
    return { status: "stale_full", reason: "too_many_commits", changedFiles, staleRelatedFiles, commitsBehind };
  }
  if (changedFiles.length > MEMORY_LIMITS.MAX_CHANGED_FILES) {
    return { status: "stale_full", reason: "too_many_changed_files", changedFiles, staleRelatedFiles, commitsBehind };
  }
  if (metadata.relatedFiles.length > 0 && staleRelatedFiles.length === metadata.relatedFiles.length) {
    return { status: "stale_full", reason: "all_related_files_changed", changedFiles, staleRelatedFiles, commitsBehind };
  }
  if (metadata.dirtyAtWrite) {
    return { status: "stale_targeted", reason: "dirty_at_write", changedFiles, staleRelatedFiles, commitsBehind };
  }
  if (changedFiles.length > 0) {
    return { status: "stale_targeted", reason: "code_changed", changedFiles, staleRelatedFiles, commitsBehind };
  }
  return { status: "fresh", reason: "clean_synced_head", changedFiles, staleRelatedFiles, commitsBehind };
}

function lessonIsExpired(metadata: NoteMetadata, nowMs: number): boolean {
  const updatedMs = metadata.updatedAt ? Date.parse(metadata.updatedAt) : Number.NaN;
  return Number.isFinite(updatedMs) && nowMs - updatedMs > LESSON_UNREACHABLE_TTL_MS;
}

function assessLesson(
  metadata: NoteMetadata,
  git: GitSnapshot,
  nowMs: number,
  mode: MemoryMode,
  getChanges: (sha: string) => string[] | null,
): Assessment {
  if (!git.is_git_repo) {
    if (mode === "strict") {
      return { status: "stale_full", reason: "strict_requires_git", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
    }
    return lessonIsExpired(metadata, nowMs)
      ? { status: "stale_full", reason: "lesson_unreachable_expired", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 }
      : { status: "stale_targeted", reason: "lesson_unreachable_recent", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
  }

  if (mode === "strict" && git.dirty_files.length > 0) {
    return { status: "stale_full", reason: "strict_dirty_tree", changedFiles: git.dirty_files, staleRelatedFiles: [], commitsBehind: 0 };
  }
  const committedChanges = metadata.sha ? getChanges(metadata.sha) : null;
  if (committedChanges === null) {
    if (mode === "strict") {
      return { status: "stale_full", reason: "lesson_unreachable", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
    }
    return lessonIsExpired(metadata, nowMs)
      ? { status: "stale_full", reason: "lesson_unreachable_expired", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 }
      : { status: "stale_targeted", reason: "lesson_unreachable_recent", changedFiles: [], staleRelatedFiles: [], commitsBehind: 0 };
  }

  const changedFiles = uniqueFiles([...committedChanges, ...git.dirty_files]);
  const staleRelatedFiles = metadata.relatedFiles.filter((file) => changedFiles.includes(file));
  if (mode === "strict") {
    return staleRelatedFiles.length > 0
      ? { status: "stale_full", reason: "strict_related_files_changed", changedFiles, staleRelatedFiles, commitsBehind: 0 }
      : { status: "fresh", reason: "strict_related_files_unchanged", changedFiles, staleRelatedFiles, commitsBehind: 0 };
  }
  if (metadata.relatedFiles.length > 0 && staleRelatedFiles.length === metadata.relatedFiles.length) {
    return { status: "stale_full", reason: "all_related_files_changed", changedFiles, staleRelatedFiles, commitsBehind: 0 };
  }
  return {
    status: changedFiles.length > 0 ? "stale_targeted" : "fresh",
    reason: changedFiles.length > 0 ? "lesson_related_files_unchanged" : "clean_synced_head",
    changedFiles,
    staleRelatedFiles,
    commitsBehind: 0,
  };
}

function escapeMemoryText(text: string): string {
  return scrubText(text).text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, truncated: false };
  let output = "";
  let used = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (used + size > maxBytes) break;
    output += char;
    used += size;
  }
  return { text: output, truncated: true };
}

interface InjectionBuild {
  injection: FreshnessReport["injection"];
  injectedLessons: number;
}

function buildInjection(
  card: string | null,
  lessons: LessonEntry[],
  omittedLessons: boolean,
): InjectionBuild {
  const opening = "<walkie_repo_memory>\n";
  const closing = "\n</walkie_repo_memory>";
  const sections: string[] = [];
  let truncated = omittedLessons;
  if (card) {
    const cardSection = `## Service card\n${escapeMemoryText(bodyFromServiceCard(card))}`;
    const boundedCard = truncateUtf8(cardSection, MEMORY_LIMITS.MAX_INJECT_SERVICE_CARD_BYTES);
    sections.push(boundedCard.text);
    truncated ||= boundedCard.truncated;
  }

  const candidates = lessons.slice(-MEMORY_LIMITS.MAX_INJECT_LESSONS_COUNT);
  const lessonHeading = "## Confirmed lessons\n";
  const includedLessons: string[] = [];
  let lessonBytes = Buffer.byteLength(lessonHeading, "utf8");
  for (const entry of candidates.slice().reverse()) {
    const bullet = `- ${escapeMemoryText(entry.body)}`;
    const separator = includedLessons.length > 0 ? "\n" : "";
    const bulletBytes = Buffer.byteLength(separator + bullet, "utf8");
    if (lessonBytes + bulletBytes > MEMORY_LIMITS.MAX_INJECT_LESSONS_BYTES) {
      truncated = true;
      continue;
    }
    includedLessons.push(bullet);
    lessonBytes += bulletBytes;
  }
  includedLessons.reverse();
  if (includedLessons.length > 0) {
    sections.push(`${lessonHeading}${includedLessons.join("\n")}`);
  }
  if (lessons.length > candidates.length) truncated = true;

  const body = sections.join("\n\n");
  if (!body) {
    return {
      injection: { included: false, byte_length: 0, truncated, markdown: null },
      injectedLessons: 0,
    };
  }
  const budget =
    MEMORY_LIMITS.MAX_INJECT_TOTAL_BYTES -
    Buffer.byteLength(opening + closing, "utf8");
  const clipped = truncateUtf8(body, budget);
  const markdown = `${opening}${clipped.text}${closing}`;
  return {
    injection: {
      included: true,
      byte_length: Buffer.byteLength(markdown, "utf8"),
      truncated: truncated || clipped.truncated,
      markdown,
    },
    injectedLessons: includedLessons.length,
  };
}

export function checkFreshness(
  dataDir: string,
  repoPath: string,
  options: MemoryOptions,
): FreshnessReport {
  const nowMs = options.nowMs ?? Date.now();
  const mode = options.memoryMode;
  if (mode === "off") {
    return {
      mode,
      status: "disabled",
      reason: "memory_disabled",
      needs_refresh: false,
      recommended_freshness_mode: "fresh_read",
      changed_since_sync: [],
      git: {
        is_git_repo: false,
        head_sha: "no-git",
        short_sha: "no-git",
        branch: "unknown",
        dirty_files: [],
      },
      service_card: {
        exists: false,
        last_synced_sha: null,
        updated_at: null,
        dirty_at_write: false,
        related_files: [],
        stale_related_files: [],
        commits_behind: 0,
        changed_files: [],
      },
      lessons: { total_entries: 0, eligible_entries: 0, injected_entries: 0 },
      injection: { included: false, byte_length: 0, truncated: false, markdown: null },
    };
  }

  const serviceCard = readIfExists(path.join(dataDir, "service-card.md"));
  const lessonsMarkdown = readIfExists(path.join(dataDir, "lessons.md"));
  const lessonEntries = parseLessons(lessonsMarkdown);
  const metadata = metadataFromServiceCard(serviceCard);
  const git = getSnapshot(dataDir, repoPath);
  const changedFiles = new Set<string>();
  const assessmentCache = new Map<string, Assessment>();
  const lessonChanges = new Map<string, string[] | null>();
  const assess = (note: NoteMetadata): Assessment => {
    const key = JSON.stringify([
      note.sha,
      note.dirtyAtWrite,
      note.relatedFiles,
      git.is_git_repo ? null : note.updatedAt,
      mode,
    ]);
    const cached = assessmentCache.get(key);
    if (cached) return cached;
    const result = assessNote(note, git, repoPath, nowMs, mode);
    assessmentCache.set(key, result);
    return result;
  };
  const getLessonChanges = (sha: string): string[] | null => {
    if (lessonChanges.has(sha)) return lessonChanges.get(sha) ?? null;
    const changed = getChangedFilesSince(repoPath, sha);
    lessonChanges.set(sha, changed);
    return changed;
  };
  const assessment = serviceCard
    ? assess(metadata)
    : null;

  for (const file of assessment?.changedFiles ?? []) changedFiles.add(file);
  for (const file of git.dirty_files) changedFiles.add(file);

  const eligibleLessons = lessonEntries.filter((entry) => {
    const lessonAssessment = assessLesson(entry.metadata, git, nowMs, mode, getLessonChanges);
    return mode === "strict"
      ? lessonAssessment.status === "fresh"
      : lessonAssessment.status !== "stale_full";
  });
  const cardEligible = Boolean(
    serviceCard &&
      assessment &&
      (mode === "strict" ? assessment.status === "fresh" : assessment.status !== "stale_full"),
  );
  const injectionBuild = buildInjection(
    cardEligible ? serviceCard : null,
    eligibleLessons,
    lessonEntries.length > eligibleLessons.length,
  );
  const injection = injectionBuild.injection;

  const status: FreshnessStatus = !serviceCard ? "empty" : assessment!.status;
  const needsRefresh = status === "empty" || status === "stale_full";
  const recommendation =
    status === "fresh"
      ? "git_verified"
      : status === "stale_targeted"
        ? "targeted_refresh"
        : "fresh_read";

  return {
    mode,
    status,
    reason: assessment?.reason ?? "service_card_missing",
    needs_refresh: needsRefresh,
    recommended_freshness_mode: recommendation,
    changed_since_sync: [...changedFiles].sort(),
    git: {
      is_git_repo: git.is_git_repo,
      head_sha: git.head_sha,
      short_sha: git.git_sha,
      branch: git.branch,
      dirty_files: git.dirty_files,
    },
    service_card: {
      exists: Boolean(serviceCard),
      last_synced_sha: metadata.sha,
      updated_at: metadata.updatedAt,
      dirty_at_write: metadata.dirtyAtWrite,
      related_files: metadata.relatedFiles,
      stale_related_files: assessment?.staleRelatedFiles ?? [],
      commits_behind: assessment?.commitsBehind ?? 0,
      changed_files: assessment?.changedFiles ?? [],
    },
    lessons: {
      total_entries: lessonEntries.length,
      eligible_entries: eligibleLessons.length,
      injected_entries: injectionBuild.injectedLessons,
    },
    injection,
  };
}

function validateRelatedFiles(files: string[] | undefined): string[] {
  if (files === undefined) return [];
  if (!Array.isArray(files)) {
    throw new MemoryError("related_files must be an array of repo-relative paths", 400, "INVALID_RELATED_FILES");
  }
  const normalized: string[] = [];
  for (const raw of files) {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new MemoryError("related_files must contain non-empty paths", 400, "INVALID_RELATED_FILES");
    }
    const file = normalizeFile(raw.trim());
    if (
      path.isAbsolute(raw) ||
      path.win32.isAbsolute(raw) ||
      file.split("/").some((part) => part === "..") ||
      file.startsWith("/")
    ) {
      throw new MemoryError("related_files must stay within the repository", 400, "INVALID_RELATED_FILES");
    }
    normalized.push(file);
  }
  const unique = [...new Set(normalized)];
  if (unique.length > MEMORY_LIMITS.MAX_RELATED_FILES) {
    throw new MemoryError(
      `related_files exceeds the ${MEMORY_LIMITS.MAX_RELATED_FILES}-file limit`,
      400,
      "INVALID_RELATED_FILES",
    );
  }
  return unique;
}

function writeAtomic(filePath: string, content: string): void {
  const temporaryPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(temporaryPath, content, "utf8");
  renameSync(temporaryPath, filePath);
}

function trimLessons(entries: LessonEntry[]): string {
  let retained = entries.slice(-MEMORY_LIMITS.MAX_LESSON_ENTRIES);
  while (
    retained.length > 0 &&
    Buffer.byteLength(retained.map((entry) => entry.markdown).join("\n\n") + "\n", "utf8") >
      MEMORY_LIMITS.MAX_LESSONS_DISK_BYTES
  ) {
    retained = retained.slice(1);
  }
  return retained.length > 0 ? `${retained.map((entry) => entry.markdown).join("\n\n")}\n` : "";
}

export function updateMemory(
  dataDir: string,
  repoPath: string,
  input: UpdateMemoryInput,
  options: MemoryOptions,
): { file: string; git_sha: string } {
  const mode = options.memoryMode;
  if (mode === "off") {
    throw new MemoryError("Memory is disabled by memory_mode=off", 409, "MEMORY_DISABLED");
  }
  const limit =
    input.target === "service-card"
      ? MEMORY_LIMITS.MAX_SERVICE_CARD_WRITE_BYTES
      : MEMORY_LIMITS.MAX_LESSON_ENTRY_WRITE_BYTES;
  if (Buffer.byteLength(input.content, "utf8") > limit) {
    throw new MemoryError(`Memory write exceeds ${limit} bytes`, 413, "MEMORY_TOO_LARGE");
  }

  const scrubbedContent = scrubText(input.content.trim()).text;
  const content =
    input.target === "lessons"
      ? scrubbedContent.replace(/^#{1,2}\s+/gm, "### ")
      : scrubbedContent;
  if (!content) throw new MemoryError("content is required", 400, "EMPTY_CONTENT");
  if (Buffer.byteLength(content, "utf8") > limit) {
    throw new MemoryError(`Memory write exceeds ${limit} bytes after normalization`, 413, "MEMORY_TOO_LARGE");
  }

  const relatedFiles = validateRelatedFiles(input.related_files);
  const git = getSnapshot(dataDir, repoPath);
  if (mode === "strict" && !git.is_git_repo) {
    throw new MemoryError("Strict memory requires a Git repository", 409, "STRICT_REQUIRES_GIT");
  }
  if (mode === "strict" && git.dirty_files.length > 0) {
    throw new MemoryError("Strict memory writes require a clean Git working tree", 409, "STRICT_DIRTY_TREE");
  }

  mkdirSync(dataDir, { recursive: true });
  const now = new Date(options.nowMs ?? Date.now()).toISOString();
  const metadata: NoteMetadata = {
    sha: git.head_sha,
    updatedAt: now,
    dirtyAtWrite: git.dirty_files.length > 0,
    relatedFiles,
  };

  if (input.target === "service-card") {
    const file = path.join(dataDir, "service-card.md");
    const frontmatter = [
      "---",
      `last_synced_sha: ${metadata.sha}`,
      `branch: ${git.branch}`,
      `updated_at: ${metadata.updatedAt}`,
      `dirty_at_write: ${metadata.dirtyAtWrite}`,
      `related_files: ${JSON.stringify(metadata.relatedFiles)}`,
      "---",
      "",
    ].join("\n");
    writeAtomic(file, `${frontmatter}${content}\n`);
    return { file, git_sha: git.git_sha };
  }

  const file = path.join(dataDir, "lessons.md");
  const existing = parseLessons(readIfExists(file));
  const existingWithoutDuplicate = existing.filter((entry) => entry.body !== content);
  const lesson: LessonEntry = {
    markdown: [
      `## ${now.slice(0, 10)} — confirmed lesson`,
      `<!-- walkie-lesson: ${JSON.stringify({
        sha: metadata.sha,
        branch: git.branch,
        updated_at: metadata.updatedAt,
        dirty_at_write: metadata.dirtyAtWrite,
        related_files: metadata.relatedFiles,
      })} -->`,
      "",
      content,
    ].join("\n"),
    body: content,
    metadata,
  };
  writeAtomic(file, trimLessons([...existingWithoutDuplicate, lesson]));
  return { file, git_sha: git.git_sha };
}
