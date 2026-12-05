import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_MAX_TURNS, DialsSchema, type Dials } from "./protocol/schema.js";

export interface WalkieConfig {
  port: number;
  maxTurns: number;
  memoryMode: MemoryMode;
  defaultDials: Dials;
}

export type MemoryMode = "lazy" | "off" | "strict";

export interface LoadConfigOptions {
  repoRoot: string;
  dataDir?: string;
}

const CODE_DEFAULTS: WalkieConfig = {
  port: 6789,
  maxTurns: DEFAULT_MAX_TURNS,
  memoryMode: "lazy",
  defaultDials: { disclosure: 4, trust: 4, autonomy: 4, instrumentation: 3 },
};

function warn(message: string): void {
  process.stderr.write(`[walkie config] ${message}\n`);
}

function integerInRange(value: unknown, name: string, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected integer from ${min} to ${max}`);
  }
  return value;
}

export function resolveDataDir(repoRoot: string, dataDir?: string): string {
  const effective = dataDir?.trim() || ".walkie";
  return path.isAbsolute(effective) ? path.resolve(effective) : path.resolve(repoRoot, effective);
}

function parseMemoryMode(value: unknown, name: string): MemoryMode {
  if (value !== "lazy" && value !== "off" && value !== "strict") {
    throw new Error(`Invalid ${name}: expected "lazy", "off", or "strict"`);
  }
  return value;
}

export function loadConfig(options: LoadConfigOptions): WalkieConfig {
  const repoRoot = path.resolve(options.repoRoot);
  const dataDir = resolveDataDir(repoRoot, options.dataDir);
  const configPath = path.join(dataDir, "config.json");
  let file: Record<string, unknown> = {};

  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("top-level JSON value must be an object");
      }
      file = parsed as Record<string, unknown>;
    } catch (err) {
      throw new Error(
        `Failed to load ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const allowed = new Set(["port", "developer", "service", "memory_mode", "max_turns", "default_dials"]);
  for (const key of Object.keys(file)) {
    if (!allowed.has(key)) warn(`unknown key "${key}" ignored (${configPath})`);
  }

  let port = CODE_DEFAULTS.port;
  if (file.port !== undefined) port = integerInRange(file.port, "port", 1, 65535)!;

  let maxTurns = CODE_DEFAULTS.maxTurns;
  if (file.max_turns !== undefined) {
    maxTurns = integerInRange(file.max_turns, "max_turns", 1, 50)!;
  }

  let memoryMode = CODE_DEFAULTS.memoryMode;
  if (file.memory_mode !== undefined) {
    memoryMode = parseMemoryMode(file.memory_mode, "memory_mode");
  }
  const envMemoryMode = process.env.WALKIE_MEMORY_MODE?.trim();
  if (envMemoryMode) memoryMode = parseMemoryMode(envMemoryMode, "WALKIE_MEMORY_MODE");

  let defaultDials = CODE_DEFAULTS.defaultDials;
  if (file.default_dials !== undefined) {
    const parsed = DialsSchema.safeParse(file.default_dials);
    if (!parsed.success) throw new Error(`Invalid default_dials: ${parsed.error.message}`);
    defaultDials = parsed.data;
  }

  return { port, maxTurns, memoryMode, defaultDials };
}

export function envPort(): number | undefined {
  const raw = process.env.WALKIE_PORT?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error("Invalid WALKIE_PORT: expected integer from 1 to 65535");
  }
  return value;
}

export function envMaxTurns(): number | undefined {
  const raw = process.env.WALKIE_MAX_TURNS?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 50) {
    throw new Error("Invalid WALKIE_MAX_TURNS: expected integer from 1 to 50");
  }
  return value;
}
