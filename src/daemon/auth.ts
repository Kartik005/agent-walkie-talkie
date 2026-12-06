import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";

export const LOCAL_SECRET_HEADER = "x-walkie-local-secret";
const LOCAL_SECRET_FILE = "local-secret";

export type LocalControlResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

export function safeTokenMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function hasValidRemoteAuth(sessionToken: string | undefined, headerToken: string): boolean {
  if (!sessionToken || !headerToken) return false;
  return safeTokenMatch(sessionToken, headerToken);
}

export function validatePublicUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid --public-url: "${rawUrl}" is not a valid URL.`);
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (parsed.protocol === "https:") {
    return trimmed;
  }
  if (parsed.protocol === "http:" && isLoopback) {
    return trimmed;
  }
  throw new Error("Invalid --public-url: non-loopback public URLs must use https://.");
}

export function isLocalClient(req: http.IncomingMessage): boolean {
  if (
    req.headers["x-forwarded-for"] ||
    req.headers["cf-connecting-ip"] ||
    req.headers["forwarded"] ||
    req.headers["x-real-ip"]
  ) {
    return false;
  }
  const addr = req.socket.remoteAddress ?? "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export function getLocalSecretPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), LOCAL_SECRET_FILE);
}

export function readLocalSecret(dataDir: string): string | undefined {
  const secretPath = getLocalSecretPath(dataDir);
  if (!existsSync(secretPath)) return undefined;
  try {
    const val = readFileSync(secretPath, "utf8").trim();
    return val || undefined;
  } catch {
    return undefined;
  }
}

export function ensureLocalSecret(dataDir: string): string {
  const resolvedDir = path.resolve(dataDir);
  mkdirSync(resolvedDir, { recursive: true });
  const secretPath = getLocalSecretPath(resolvedDir);
  const existing = readLocalSecret(resolvedDir);
  if (existing) {
    if (process.platform !== "win32") {
      try {
        chmodSync(secretPath, 0o600);
      } catch {
        // Best effort on POSIX
      }
    }
    return existing;
  }

  const secret = randomBytes(32).toString("hex");
  writeFileSync(secretPath, `${secret}\n`, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      chmodSync(secretPath, 0o600);
    } catch {
      // Best effort on POSIX
    }
  }
  return secret;
}

export function localAuthHeaders(secret?: string): Record<string, string> {
  return secret ? { [LOCAL_SECRET_HEADER]: secret } : {};
}

function isAllowedLoopbackHost(hostHeader: string, port?: number): boolean {
  const normalized = hostHeader.trim().toLowerCase();
  if (!normalized) return false;
  if (port !== undefined) {
    return (
      normalized === `localhost:${port}` ||
      normalized === `127.0.0.1:${port}` ||
      normalized === `[::1]:${port}`
    );
  }
  return /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(normalized);
}

function isAllowedLoopbackOrigin(originHeader: string, port?: number): boolean {
  const normalized = originHeader.trim().toLowerCase();
  if (!normalized || normalized === "null") return false;
  if (port !== undefined) {
    return (
      normalized === `http://localhost:${port}` ||
      normalized === `http://127.0.0.1:${port}` ||
      normalized === `http://[::1]:${port}`
    );
  }
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(normalized);
}

function extractProvidedLocalSecret(req: http.IncomingMessage): string {
  const headerVal = req.headers[LOCAL_SECRET_HEADER];
  const direct = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof direct === "string" && direct.trim()) return direct.trim();

  const authHeader = req.headers.authorization;
  const auth = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  return "";
}

export function validateLocalControl(
  req: http.IncomingMessage,
  localSecret: string,
  expectedPort?: number,
): LocalControlResult {
  if (!isLocalClient(req)) {
    return { ok: false, status: 403, error: "Local control endpoints are loopback-only" };
  }

  const port = expectedPort ?? req.socket?.localPort;
  const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  if (typeof rawHost !== "string" || !isAllowedLoopbackHost(rawHost, port)) {
    return { ok: false, status: 403, error: "Forbidden: invalid Host header" };
  }

  const rawOrigin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
  if (rawOrigin !== undefined && !isAllowedLoopbackOrigin(rawOrigin, port)) {
    return { ok: false, status: 403, error: "Forbidden: cross-origin request rejected" };
  }

  const rawReferer = Array.isArray(req.headers.referer) ? req.headers.referer[0] : req.headers.referer;
  if (rawReferer !== undefined) {
    let refererOrigin = "";
    try {
      refererOrigin = new URL(rawReferer).origin;
    } catch {
      return { ok: false, status: 403, error: "Forbidden: invalid Referer header" };
    }
    if (!isAllowedLoopbackOrigin(refererOrigin, port)) {
      return { ok: false, status: 403, error: "Forbidden: cross-origin referer rejected" };
    }
  }

  const providedSecret = extractProvidedLocalSecret(req);
  if (!localSecret || !providedSecret || !safeTokenMatch(localSecret, providedSecret)) {
    return { ok: false, status: 401, error: "Unauthorized: invalid or missing local control secret" };
  }

  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const method = (req.method ?? "GET").toUpperCase();
  if (pathname.startsWith("/local/") && (method === "POST" || method === "PUT")) {
    const rawContentType = Array.isArray(req.headers["content-type"])
      ? req.headers["content-type"][0]
      : req.headers["content-type"];
    const mediaType = (rawContentType ?? "").split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") {
      return { ok: false, status: 415, error: "Unsupported Media Type: Content-Type must be application/json" };
    }
  }

  return { ok: true };
}
