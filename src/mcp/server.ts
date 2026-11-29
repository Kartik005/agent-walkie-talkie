import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import path from "node:path";
import { z } from "zod";

const DAEMON_URL = (process.env.WALKIE_DAEMON_URL ?? "http://127.0.0.1:6789").replace(/\/+$/, "");
const REPO_PATH = process.env.WALKIE_REPO_PATH ?? process.cwd();
const DEFAULT_DEV = process.env.WALKIE_DEV ?? "dev";
const DEFAULT_SERVICE = process.env.WALKIE_SERVICE ?? path.basename(REPO_PATH);
const DEFAULT_MODEL = process.env.WALKIE_MODEL ?? "unknown-model";
const DEFAULT_EFFORT = process.env.WALKIE_EFFORT ?? "medium";

const DialsInput = z
  .object({
    disclosure: z.number().int().min(1).max(10).optional(),
    trust: z.number().int().min(1).max(10).optional(),
    autonomy: z.number().int().min(1).max(10).optional(),
    instrumentation: z.number().int().min(1).max(10).optional(),
  })
  .optional();

async function daemonRequest(endpoint: string, init?: RequestInit) {
  try {
    const res = await fetch(`${DAEMON_URL}${endpoint}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Keep raw text if non-JSON
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      data: {
        error: `Cannot reach Walkie daemon at ${DAEMON_URL} (${message}). Start it with: npx tsx src/cli.ts daemon`,
      },
    };
  }
}

function formatResult(res: { ok: boolean; data: unknown }) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(res.data, null, 2) }],
    ...(res.ok ? {} : { isError: true }),
  };
}

export async function startMcpServer(): Promise<void> {
  const server = new McpServer({
    name: "agent-walkie",
    version: "0.1.0",
  });

  // 1. walkie_session_start
  server.registerTool(
    "walkie_session_start",
    {
      description:
        "Start a walkie-talkie debugging session with a peer agent. Runs a free Git freshness check on .walkie/ memory and sends an INTRO handshake envelope.",
      inputSchema: {
        peer_url: z.string().url().describe("Peer daemon URL (e.g. http://127.0.0.1:6792 or ngrok URL)"),
        topic: z.string().min(1).describe("Short slug/title for the bug or feature"),
        summary: z.string().min(1).describe("Initial problem framing for the peer"),
        details: z.string().optional().describe("Relevant context (secrets are auto-scrubbed)"),
        dials: DialsInput.describe("Session-scoped 1-10 dials (disclosure, trust, autonomy, instrumentation)"),
        max_turns: z.number().int().min(1).max(50).optional().describe("Turn circuit breaker (default 8)"),
        model: z.string().optional().describe("Your model name for peer calibration"),
        effort: z.string().optional().describe("Your reasoning effort level (low, medium, high)"),
        service: z.string().optional().describe("Local service name (defaults to folder name)"),
        developer: z.string().optional().describe("Developer handle"),
      },
    },
    async (args) => {
      const freshness = await daemonRequest("/local/freshness", {
        method: "POST",
        body: JSON.stringify({ repo_path: REPO_PATH }),
      });

      const sendRes = await daemonRequest("/local/send", {
        method: "POST",
        body: JSON.stringify({
          target_url: args.peer_url,
          repo_path: REPO_PATH,
          developer: args.developer ?? DEFAULT_DEV,
          service: args.service ?? DEFAULT_SERVICE,
          model: args.model ?? DEFAULT_MODEL,
          effort: args.effort ?? DEFAULT_EFFORT,
          topic: args.topic,
          intent: "INTRO",
          max_turns: args.max_turns ?? 8,
          dials: args.dials,
          freshness: { mode: "git_verified", files_checked: [] },
          body: {
            summary: args.summary,
            details: args.details ?? "",
            claims: [],
            ask: "Acknowledge handshake, share your service card and model/dials, and confirm readiness.",
          },
        }),
      });

      return formatResult({
        ok: sendRes.ok,
        data: {
          handshake: sendRes.data,
          freshness: freshness.data,
          reminder:
            "Before making edits or running invasive commands, propose a single pre-flight permission manifest to your developer.",
        },
      });
    }
  );

  // 2. walkie_send
  server.registerTool(
    "walkie_send",
    {
      description:
        "Send a structured walkie-talkie message (QUESTION, EVIDENCE, PROPOSE_RESOLVE, CONFIRM_RESOLVE, NEEDS_HUMAN) via the crash-safe outbox.",
      inputSchema: {
        thread_id: z.string().min(1).describe("Thread ID from session start or inbox"),
        topic: z.string().min(1).describe("Thread topic"),
        intent: z.enum([
          "INTRO",
          "QUESTION",
          "EVIDENCE",
          "LIVE_ARM",
          "LIVE_ACK",
          "PROPOSE_RESOLVE",
          "CONFIRM_RESOLVE",
          "NEEDS_HUMAN",
        ]),
        summary: z.string().min(1).describe("One-line headline of your finding or question"),
        details: z.string().optional().describe("Supporting context (respect your Disclosure dial)"),
        claims: z
          .array(
            z.object({
              statement: z.string().min(1),
              proof: z.string().min(1).describe("Exact file:line, log snippet, or sanitized payload"),
            })
          )
          .optional(),
        ask: z.string().nullable().optional().describe("Specific next check you want the peer to perform"),
        files_checked: z.array(z.string()).optional().describe("Files freshly inspected for this turn"),
        freshness_mode: z.enum(["git_verified", "targeted_refresh", "fresh_read"]).optional(),
        dials: DialsInput,
        target_url: z.string().url().optional().describe("Only needed if peer has no callback_url"),
      },
    },
    async (args) => {
      const res = await daemonRequest("/local/send", {
        method: "POST",
        body: JSON.stringify({
          target_url: args.target_url,
          repo_path: REPO_PATH,
          developer: DEFAULT_DEV,
          service: DEFAULT_SERVICE,
          model: DEFAULT_MODEL,
          effort: DEFAULT_EFFORT,
          thread_id: args.thread_id,
          topic: args.topic,
          intent: args.intent,
          dials: args.dials,
          freshness: {
            mode: args.freshness_mode ?? "fresh_read",
            files_checked: args.files_checked ?? [],
          },
          body: {
            summary: args.summary,
            details: args.details ?? "",
            claims: args.claims ?? [],
            ask: args.ask ?? null,
          },
        }),
      });
      return formatResult(res);
    }
  );

  // 3. walkie_inbox
  server.registerTool(
    "walkie_inbox",
    {
      description:
        "Read incoming messages from peer agents. Defaults to 'pending' (UNREAD + CLAIMED) so unanswered messages survive crashes.",
      inputSchema: {
        status: z.enum(["pending", "unread", "all"]).optional().describe("Default: pending"),
        thread_id: z.string().optional().describe("Filter to a specific thread"),
        limit: z.number().int().min(1).max(50).optional().describe("Max messages to return"),
      },
    },
    async (args) => {
      const qs = new URLSearchParams({ status: args.status ?? "pending" });
      if (args.thread_id) qs.set("thread_id", args.thread_id);
      if (args.limit) qs.set("limit", String(args.limit));
      const res = await daemonRequest(`/local/inbox?${qs.toString()}`);
      return formatResult(res);
    }
  );

  // 4. walkie_live_arm
  server.registerTool(
    "walkie_live_arm",
    {
      description:
        "Coordinate a live repro ('3, 2, 1, Fire') using a shared correlation_id so the peer can watch logs before the request fires.",
      inputSchema: {
        thread_id: z.string().min(1),
        topic: z.string().min(1),
        action: z.enum(["arm", "ack"]).describe("'arm' asks peer to watch logs; 'ack' confirms you are watching"),
        correlation_id: z.string().min(1).describe("Unique trace tag (e.g. wt-8821) to attach to the live request"),
        log_path: z.string().optional().describe("Optional log file path being watched"),
        timeout_sec: z.number().int().min(5).max(300).optional().describe("How long to watch (default 60s)"),
      },
    },
    async (args) => {
      const isArm = args.action === "arm";
      const res = await daemonRequest("/local/send", {
        method: "POST",
        body: JSON.stringify({
          repo_path: REPO_PATH,
          developer: DEFAULT_DEV,
          service: DEFAULT_SERVICE,
          model: DEFAULT_MODEL,
          effort: DEFAULT_EFFORT,
          thread_id: args.thread_id,
          topic: args.topic,
          intent: isArm ? "LIVE_ARM" : "LIVE_ACK",
          freshness: { mode: "fresh_read", files_checked: [] },
          body: {
            summary: isArm
              ? `Arming live repro for correlation_id=${args.correlation_id}`
              : `Armed and watching logs for correlation_id=${args.correlation_id}`,
            details: JSON.stringify({
              correlation_id: args.correlation_id,
              log_path: args.log_path ?? null,
              timeout_sec: args.timeout_sec ?? 60,
            }),
            claims: [],
            ask: isArm
              ? `Start watching logs for "${args.correlation_id}" and reply with walkie_live_arm(action="ack").`
              : `Fire the request tagged with "${args.correlation_id}" now.`,
          },
        }),
      });
      return formatResult(res);
    }
  );

  // 5. walkie_memory_update
  server.registerTool(
    "walkie_memory_update",
    {
      description:
        "Save verified service contracts (service-card) or resolved cross-service root causes (lessons) to .walkie/ stamped with the current Git SHA.",
      inputSchema: {
        target: z.enum(["service-card", "lessons"]),
        content: z.string().min(1).describe("Concise markdown content to write or append"),
        related_files: z.array(z.string()).optional().describe("Repo-relative file paths this memory depends on"),
      },
    },
    async (args) => {
      const res = await daemonRequest("/local/memory", {
        method: "POST",
        body: JSON.stringify({
          repo_path: REPO_PATH,
          target: args.target,
          content: args.content,
          related_files: args.related_files ?? [],
        }),
      });
      return formatResult(res);
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`agent-walkie MCP server running (daemon: ${DAEMON_URL}, repo: ${REPO_PATH})`);
}