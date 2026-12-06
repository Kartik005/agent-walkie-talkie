# Codebase Map (`feat/v1.3`)

## Modules (Exact Line Counts)
| Path | Lines | Responsibility |
|---|---:|---|
| `src/cli.ts` | 648 | CLI entrypoint (`host`, `join`, `watch`, `init`, `brief`, etc.) |
| `src/brief.ts` | 238 | Assembles CTO handoff bundle (`walkie brief`) + clipboard |
| `src/config.ts` | 117 | Loads `.walkie/config.json`, env overrides, `resolveDataDir` |
| `src/adapters/init.ts` | 218 | Portable `PATH`-based `walkie init` (Copilot/Claude/Antigravity) |
| `src/adapters/hook.ts` | 102 | Loopback summary hook (Claude/Copilot/`injectSteps`) |
| `src/adapters/SKILL.md` | 55 | Walkie protocol skill copied to agent skill dirs |
| `src/daemon/server.ts` | 845 | HTTP daemon, peer/local routes, `/local/events`, disambiguation |
| `src/daemon/store.ts` | 576 | Disk inbox/outbox/threads, backoff worker, 200-cap `thread-events` |
| `src/daemon/registry.ts` | 320 | `{pid, token}` locked `~/.walkie/local-peers.json` + discovery |
| `src/daemon/memory.ts` | 684 | Git-anchored `service-card` + `lessons` cache (frozen) |
| `src/daemon/live.ts` | 183 | File-tail `LIVE_ARM`/`LIVE_ACK` log watcher (5–300s) |
| `src/daemon/tunnel.ts` | 173 | Spawns `cloudflared` (fallback `ngrok`) quick tunnels |
| `src/daemon/git.ts` | 82 | `inspectGit` SHA/branch + 50-item `dirty_files` cap |
| `src/daemon/audit.ts` | 26 | Appends daily `logs/YYYY-MM-DD/<thread>.jsonl` entries |
| `src/mcp/server.ts` | 805 | Stdio MCP shim, auto-spawn, 6 tools + `/walkie` prompt |
| `src/protocol/schema.ts` | 110 | Zod envelope, dials, handshake, and local request schemas |
| `src/protocol/scrubber.ts` | 78 | Regex redaction (`[REDACTED:<type>]`) for outbound bodies |
| `src/test/*.test.ts` | 1618+ | `v1.2.test.ts` (395), `v1.3.test.ts` (673), `memory.test.ts` (550) |

## HTTP Endpoints (`src/daemon/server.ts`)
- **Public / Peer:** `GET /health`, `POST /handshake`, `POST /message`
- **Local Control (`/local/*` + shutdown):** `POST /_shutdown`, `GET /local/status`, `POST /local/connect`, `GET /local/peers`, `POST /local/send`, `GET /local/inbox/summary`, `GET /local/events`, `GET /local/inbox`, `GET /local/outbox`, `POST /local/retry`, `POST /local/freshness`, `POST /local/memory`, `POST /local/live/watch`, `GET /local/live/capture`

## CLI Subcommands (`src/cli.ts`)
`host`, `join`, `status`, `watch`, `peers`, `init`, `daemon`, `connect`, `mcp`, `hook`, `send`, `inbox`, `outbox`, `retry`, `brief`

## MCP Tools & Prompt (`src/mcp/server.ts`)
- **Tools (6):** `walkie_status`, `walkie_session_start`, `walkie_send`, `walkie_inbox`, `walkie_live_arm`, `walkie_memory_update`
- **Prompt (1):** `/walkie`

## Config Resolution Order (As Built)
- **`dataDir`:** `--data-dir` / `WALKIE_DATA_DIR` > `.walkie` under `repoRoot` (`resolveDataDir`).
- **Daemon `port`:** `--port` > `WALKIE_PORT` > `config.json` `port` > `6789` (auto-increments free port when `--port` and `WALKIE_PORT` are unset).
- **Client/MCP target:** `WALKIE_PORT` > `WALKIE_DAEMON_URL` > live `(repo_root, data_dir)` in `local-peers.json` > `config.json` `port` > `6789` (MCP auto-spawns if absent).
- **`max_turns` / `memory_mode`:** `--max-turns` > `WALKIE_MAX_TURNS` > `config.json` > `16`; `WALKIE_MEMORY_MODE` > `config.json` > `"lazy"`.
