import { z } from "zod";

export const DEFAULT_MAX_TURNS = 16;

export const IntentSchema = z.enum([
  "INTRO",
  "QUESTION",
  "EVIDENCE",
  "LIVE_ARM",
  "LIVE_ACK",
  "PROPOSE_RESOLVE",
  "CONFIRM_RESOLVE",
  "NEEDS_HUMAN",
]);

export type Intent = z.infer<typeof IntentSchema>;

export const TURN_CAP_EXEMPT_INTENTS: ReadonlySet<Intent> = new Set([
  "CONFIRM_RESOLVE",
  "NEEDS_HUMAN",
]);

export const DialsSchema = z.object({
  disclosure: z.number().int().min(1).max(10).default(4),
  trust: z.number().int().min(1).max(10).default(4),
  autonomy: z.number().int().min(1).max(10).default(4),
  instrumentation: z.number().int().min(1).max(10).default(3),
});

export type Dials = z.infer<typeof DialsSchema>;

export const SenderSchema = z.object({
  agent_id: z.string().min(1),
  service: z.string().min(1),
  branch: z.string().min(1),
  model: z.string().min(1),
  effort: z.string().min(1),
  git_sha: z.string().min(1),
  dirty_files: z.array(z.string()).default([]),
  dials: DialsSchema,
  callback_url: z.string().url().optional(),
});

export const FreshnessSchema = z.object({
  mode: z.enum(["git_verified", "targeted_refresh", "fresh_read"]),
  files_checked: z.array(z.string()).default([]),
});

export const ClaimSchema = z.object({
  statement: z.string().min(1),
  proof: z.string().min(1),
});

export const BodySchema = z.object({
  summary: z.string().min(1),
  details: z.string().default(""),
  claims: z.array(ClaimSchema).default([]),
  ask: z.string().nullable().default(null),
});

export const EnvelopeSchema = z.object({
  protocol: z.literal("walkie/1.0"),
  message_id: z.string().min(1),
  thread_id: z.string().min(1),
  topic: z.string().min(1),
  timestamp: z.string().datetime(),
  turn: z.number().int().min(1),
  max_turns: z.number().int().min(1).max(50).default(DEFAULT_MAX_TURNS),
  intent: IntentSchema,
  sender: SenderSchema,
  freshness: FreshnessSchema,
  body: BodySchema,
});

export type Envelope = z.infer<typeof EnvelopeSchema>;

export const LocalSendRequestSchema = z.object({
  peer: z.string().min(1).optional(),
  target_url: z.string().url().optional(),
  repo_path: z.string().optional(),
  developer: z.string().default("dev"),
  service: z.string().default("local-service"),
  model: z.string().default("unknown-model"),
  effort: z.string().default("medium"),
  thread_id: z.string().optional(),
  topic: z.string().min(1),
  intent: IntentSchema,
  max_turns: z.number().int().min(1).max(50).default(DEFAULT_MAX_TURNS),
  dials: DialsSchema.partial().optional(),
  freshness: FreshnessSchema.optional(),
  body: BodySchema,
});

export type LocalSendRequest = z.infer<typeof LocalSendRequestSchema>;

export const LocalConnectRequestSchema = z.object({
  peer_url: z.string().url(),
  token: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
});

export type LocalConnectRequest = z.infer<typeof LocalConnectRequestSchema>;

export const HandshakeRequestSchema = z.object({
  public_url: z.string().url(),
  token: z.string().min(1).optional(),
  peer_name: z.string().min(1),
});

export type HandshakeRequest = z.infer<typeof HandshakeRequestSchema>;