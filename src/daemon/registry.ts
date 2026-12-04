import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export interface LocalPeerEntry {
  peer_name: string;
  port: number;
  repo_root: string;
  pid: number;
  updated_at: string;
}

export interface LiveHealthInfo {
  ok: boolean;
  app?: string;
  version?: string;
  port?: number;
  repo_root?: string;
  service?: string;
  public_url?: string | null;
  has_token?: boolean;
}

interface RegistryFile {
  peers: LocalPeerEntry[];
}

function getRegistryPath(): string {
  const dir = path.join(os.homedir(), ".walkie");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, "local-peers.json");
}

export function normalizeRepoPath(raw: string): string {
  const resolved = path.resolve(raw);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function readRegistry(): RegistryFile {
  const filePath = getRegistryPath();
  if (!existsSync(filePath)) return { peers: [] };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<RegistryFile>;
    return { peers: Array.isArray(parsed.peers) ? parsed.peers : [] };
  } catch {
    return { peers: [] };
  }
}

function writeRegistry(data: RegistryFile): void {
  const filePath = getRegistryPath();
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, filePath);
  if (process.platform !== "win32") {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Best effort on POSIX
    }
  }
}

export function registerLocalPeer(entry: Omit<LocalPeerEntry, "updated_at">): void {
  const reg = readRegistry();
  const targetRepo = normalizeRepoPath(entry.repo_root);
  const filtered = reg.peers.filter(
    (p) => p.port !== entry.port && normalizeRepoPath(p.repo_root) !== targetRepo,
  );
  filtered.push({
    ...entry,
    repo_root: path.resolve(entry.repo_root),
    updated_at: new Date().toISOString(),
  });
  writeRegistry({ peers: filtered });
}

export function unregisterLocalPeer(port: number): void {
  const reg = readRegistry();
  const filtered = reg.peers.filter((p) => p.port !== port);
  if (filtered.length !== reg.peers.length) {
    writeRegistry({ peers: filtered });
  }
}

export async function probeDaemonHealth(port: number, timeoutMs = 350): Promise<LiveHealthInfo | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as LiveHealthInfo;
    if (data.ok && data.app === "agent-walkie") return data;
    return null;
  } catch {
    return null;
  }
}

export async function findLiveDaemonForRepo(
  repoRoot: string,
): Promise<{ entry: LocalPeerEntry; health: LiveHealthInfo } | null> {
  const targetRepo = normalizeRepoPath(repoRoot);
  const reg = readRegistry();
  const match = reg.peers.find((p) => normalizeRepoPath(p.repo_root) === targetRepo);
  if (!match) return null;

  const health = await probeDaemonHealth(match.port);
  if (!health) {
    unregisterLocalPeer(match.port);
    return null;
  }
  if (health.repo_root && normalizeRepoPath(health.repo_root) !== targetRepo) {
    return null;
  }
  return { entry: match, health };
}

export async function discoverLocalPeers(excludePort?: number): Promise<LocalPeerEntry[]> {
  const reg = readRegistry();
  const checked = await Promise.all(
    reg.peers.map(async (entry) => ({
      entry,
      health: await probeDaemonHealth(entry.port),
    })),
  );

  const liveAll = checked.filter((item) => item.health !== null).map((item) => item.entry);
  if (liveAll.length !== reg.peers.length) {
    writeRegistry({ peers: liveAll });
  }

  const peers = liveAll.filter((p) => p.port !== excludePort);

  // Disambiguate duplicate repo names (e.g., two git worktrees of the same repo)
  const nameCounts = new Map<string, number>();
  for (const p of peers) {
    nameCounts.set(p.peer_name, (nameCounts.get(p.peer_name) ?? 0) + 1);
  }

  return peers.map((p) =>
    (nameCounts.get(p.peer_name) ?? 0) > 1
      ? { ...p, peer_name: `${p.peer_name}:${p.port}` }
      : p,
  );
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, "127.0.0.1");
  });
}

export async function findFreePort(startPort = 6789, maxAttempts = 50): Promise<number> {
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (await isPortAvailable(candidate)) return candidate;
  }
  throw new Error(`No free port found in range ${startPort}-${startPort + maxAttempts - 1}`);
}