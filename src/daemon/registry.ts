import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export interface LocalPeerEntry {
  peer_name: string;
  port: number;
  repo_root: string;
  data_dir: string;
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
  data_dir?: string;
}

interface RegistryFile {
  peers: LocalPeerEntry[];
}

function getRegistryPath(): string {
  const dir = path.resolve(
    process.env.WALKIE_REGISTRY_DIR?.trim() || path.join(os.homedir(), ".walkie"),
  );
  mkdirSync(dir, { recursive: true });
  return path.join(dir, "local-peers.json");
}

export function normalizeRepoPath(raw: string): string {
  const resolved = path.resolve(raw);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function readRegistry(): RegistryFile {
  const filePath = getRegistryPath();
  const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<RegistryFile>;
      return { peers: Array.isArray(parsed.peers) ? parsed.peers : [] };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { peers: [] };
      if (error instanceof SyntaxError) return { peers: [] };
      if ((code !== "EPERM" && code !== "EBUSY") || attempt === 4) throw error;
      Atomics.wait(sleepBuffer, 0, 0, 10 * (attempt + 1));
    }
  }
  return { peers: [] };
}

function writeRegistry(data: RegistryFile): void {
  const filePath = getRegistryPath();
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
  let renamed = false;
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code !== "EPERM" && code !== "EBUSY") || attempt === 4) throw error;
        Atomics.wait(sleepBuffer, 0, 0, 10 * (attempt + 1));
      }
    }
  } finally {
    if (!renamed) {
      try {
        unlinkSync(tmpPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  if (process.platform !== "win32") {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Best effort on POSIX
    }
  }
}

interface RegistryLock {
  pid: number;
  token: string;
}

function readRegistryLock(lockPath: string): RegistryLock | null {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<RegistryLock>;
    return typeof parsed.pid === "number" && typeof parsed.token === "string"
      ? { pid: parsed.pid, token: parsed.token }
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function unlinkLockIfOwned(lockPath: string, expected: RegistryLock): void {
  const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 5; attempt++) {
    const actual = readRegistryLock(lockPath);
    if (!actual || actual.token !== expected.token || actual.pid !== expected.pid) return;
    try {
      unlinkSync(lockPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if ((code !== "EPERM" && code !== "EBUSY") || attempt === 4) throw error;
      Atomics.wait(sleepBuffer, 0, 0, 10 * (attempt + 1));
    }
  }
}

function withRegistryLock<T>(callback: () => T): T {
  const filePath = getRegistryPath();
  const lockPath = `${filePath}.lock`;
  const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 5000;
  let ownedLock: RegistryLock | undefined;

  while (!ownedLock) {
    const lock: RegistryLock = { pid: process.pid, token: randomUUID() };
    let created = false;
    try {
      const lockFd = openSync(lockPath, "wx", 0o600);
      created = true;
      try {
        writeFileSync(lockFd, JSON.stringify(lock), "utf8");
      } finally {
        closeSync(lockFd);
      }
      ownedLock = lock;
    } catch (error) {
      if (created) unlinkLockIfOwned(lockPath, lock);
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EBUSY") throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 30_000) {
          const staleLock = readRegistryLock(lockPath);
          if (staleLock) {
            const stillStaleLock = readRegistryLock(lockPath);
            if (
              stillStaleLock?.token === staleLock.token &&
              stillStaleLock.pid === staleLock.pid
            ) {
              unlinkLockIfOwned(lockPath, staleLock);
            }
          }
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
      }
      if (Date.now() >= deadline) throw new Error("Timed out acquiring local peer registry lock");
      Atomics.wait(sleepBuffer, 0, 0, 10);
    }
  }

  try {
    return callback();
  } finally {
    unlinkLockIfOwned(lockPath, ownedLock);
  }
}

export function registerLocalPeer(entry: Omit<LocalPeerEntry, "updated_at">): void {
  withRegistryLock(() => {
    const reg = readRegistry();
    const targetRepo = normalizeRepoPath(entry.repo_root);
    const targetDataDir = normalizeRepoPath(entry.data_dir);
    const filtered = reg.peers.filter(
      (p) =>
        p.port !== entry.port &&
        (normalizeRepoPath(p.repo_root) !== targetRepo ||
          normalizeRepoPath(p.data_dir ?? path.join(p.repo_root, ".walkie")) !== targetDataDir),
    );
    filtered.push({
      ...entry,
      repo_root: path.resolve(entry.repo_root),
      data_dir: path.resolve(entry.data_dir),
      updated_at: new Date().toISOString(),
    });
    writeRegistry({ peers: filtered });
  });
}

export function unregisterLocalPeer(port: number): void {
  withRegistryLock(() => {
    const reg = readRegistry();
    const filtered = reg.peers.filter((p) => p.port !== port);
    if (filtered.length !== reg.peers.length) writeRegistry({ peers: filtered });
  });
}

export async function probeDaemonHealth(port: number, timeoutMs = 350): Promise<LiveHealthInfo | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      redirect: "error",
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
  dataDir?: string,
): Promise<{ entry: LocalPeerEntry; health: LiveHealthInfo } | null> {
  const targetRepo = normalizeRepoPath(repoRoot);
  const targetDataDir = dataDir ? normalizeRepoPath(dataDir) : undefined;
  const candidates = readRegistry().peers.filter(
    (p) =>
      normalizeRepoPath(p.repo_root) === targetRepo &&
      (!targetDataDir ||
        normalizeRepoPath(p.data_dir ?? path.join(p.repo_root, ".walkie")) === targetDataDir),
  );
  for (const match of candidates) {
    const health = await probeDaemonHealth(match.port);
    if (!health) {
      unregisterLocalPeer(match.port);
      continue;
    }
    if (
      health.repo_root &&
      normalizeRepoPath(health.repo_root) !== targetRepo
    ) {
      continue;
    }
    if (
      targetDataDir &&
      health.data_dir &&
      normalizeRepoPath(health.data_dir) !== targetDataDir
    ) {
      continue;
    }
    return { entry: match, health };
  }
  return null;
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
    const staleEntries = new Set(
      checked
        .filter((item) => item.health === null)
        .map(({ entry }) => `${entry.port}:${entry.updated_at}`),
    );
    withRegistryLock(() => {
      const current = readRegistry();
      const peers = current.peers.filter(
        (peer) => !staleEntries.has(`${peer.port}:${peer.updated_at}`),
      );
      if (peers.length !== current.peers.length) writeRegistry({ peers });
    });
  }

  const peers = liveAll.filter((p) => p.port !== excludePort);
  return peers;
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