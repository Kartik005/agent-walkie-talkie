# Codebase Map (`feat/v1.3`)

## Modules (Exact Line Counts)
| Path | Lines | Responsibility |
|---|---:|---|
| `src/cli.ts` | 709 | CLI entrypoint (`host`, `join`, `watch`, `init`, `brief`, etc.) |
| `src/brief.ts` | 239 | Assembles CTO handoff bundle (`walkie brief`) + clipboard |
| `src/config.ts` | 109 | Loads `.walkie/config.json`, env overrides, `resolveDataDir` |
| `src/adapters/init.ts` | 218 | Portable `walkie init` (Copilot/Claude `Stop: 210`s/Antigravity) |
| `src/adapters/hook.ts` | 385 | Count-only summary hooks + Claude `Stop` wait/loop-guard |
| `src/adapters/SKILL.md` | 47 | Walkie protocol skill (multi-bug scoping + `mode: "preview"` gate) |
| `src/daemon/auth.ts` | 195 | Local secret (`0600`), timing-safe auth, Host/Origin/URL checks |
| `src/daemon/server.ts` | 876 | HTTP daemon, local auth gate, `/local/events`, `/handshake` |
| `src/daemon/store.ts` | 584 | Disk inbox/outbox/threads, pinned `peer_url`, 200-cap events |
| `src/daemon/registry.ts` | 321 | `{pid, token}` locked `~/.walkie/local-peers.json` (no secrets) |
| `src/daemon/memory.ts` | 684 | Git-anchored `service-card` + `lessons` cache (frozen) |
| `src/daemon/live.ts` | 183 | File-tail `LIVE_ARM`/`LIVE_ACK` log watcher (5–300s) |
| `src/daemon/tunnel.ts` | 174 | Spawns `cloudflared` (fallback `ngrok`) quick tunnels |
| `src/daemon/git.ts` | 82 | `inspectGit` SHA/branch + 50-item `dirty_files` cap |
| `src/daemon/audit.ts` | 26 | Appends daily `logs/YYYY-MM-DD/<thread>.jsonl` entries |
| `src/mcp/server.ts` | 981 | Stdio MCP shim, `mode: "preview" \| "send"` gate, `<untrusted_peer_message>` fencing |
| `src/protocol/schema.ts` | 99 | Zod envelope, handshake, and local request schemas |
| `src/protocol/scrubber.ts` | 82 | Regex redaction (`[REDACTED:<type>]`) for outbound bodies |
| `src/test/*.test.ts` | 2886 | 7 files / 6 TAP suites (`52/52` tests passing) |
| `SECURITY.md` | 28 | Verified security controls and explicit trust non-boundaries |

## HTTP Endpoints (`src/daemon/server.ts`)
- **Public / Peer:** `GET /health`, `POST /handshake`, `POST /message` (token-gated when `publicUrl` set or non-loopback)
- **Local Control (`validateLocalControl`):** `POST /_shutdown`, `GET /local/status`, `POST /local/connect`, `GET /local/peers`, `POST /local/send`, `GET /local/inbox/summary`, `GET /local/events`, `GET /local/inbox`, `GET /local/outbox`, `POST /local/retry`, `POST /local/freshness`, `POST /local/memory`, `POST /local/live/watch`, `GET /local/live/capture`

## CLI Subcommands (`src/cli.ts`)
`host`, `join`, `status`, `watch`, `peers`, `init`, `daemon`, `connect`, `mcp`, `hook`, `send`, `inbox`, `outbox`, `retry`, `brief`

## MCP Tools & Prompt (`src/mcp/server.ts`)
- **Tools (6):** `walkie_status`, `walkie_session_start`, `walkie_send`, `walkie_inbox`, `walkie_live_arm`, `walkie_memory_update`
- **Prompt (1):** `/walkie`
