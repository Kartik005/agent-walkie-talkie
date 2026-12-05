# agent-walkie-talkie

Peer-to-peer walkie-talkie for coding agents (CLI: `walkie`).

Connects two coding agents (Claude Code or GitHub Copilot) across repositories or machines to exchange structured `file:line` debugging turns over a local HTTP daemon (`127.0.0.1`, unauthenticated on loopback) and optional token-authenticated remote tunnels (`X-Walkie-Token`).

`v1.1.0` (early release) · Node.js >= 20 · Tested manually on Windows PowerShell (no automated CI matrix yet) · MIT
Not for: unattended autonomous code editing, multi-user team chat, or environments where payloads cannot pass through a tunnel provider or your agent's model provider.

`walkie` spawns local processes (`cloudflared`/`ngrok`, `git`, detached daemons), binds a loopback HTTP port reachable by any local OS process, and routes peer messages into your coding agent's context. See [Security](#security).

## Install

From a local clone of this repository (requires Node.js 20+; remote sessions also need [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or `ngrok` on `PATH`):

```bash
npm install && npm run build && npm link
```

Initialize each target repository once (writes `.mcp.json`, `.walkie/config.json`, hooks, `SKILL.md`, and `.gitignore`):

```bash
cd /path/to/your-service
walkie init --agent all --dev <your-handle> --service <service-name>
```

## Quick start

### Remote pair debugging (two developers)

1. **Host** starts a daemon and quick tunnel in Repo A:
   ```bash
   walkie host --service checkout-api
   ```
   Captured on Windows PowerShell (2026-12-02, temp `--data-dir` normalized to `.walkie`):
   ```text
   Walkie daemon (checkout-api) listening on [http://127.0.0.1:6789](http://127.0.0.1:6789) (data: .walkie, auth: token)
   Starting quick tunnel (cloudflared -> ngrok)...

   Share this single command with your peer (paste in their terminal):
     walkie join [https://kelkoo-les-addressing-dim.trycloudflare.com](https://kelkoo-les-addressing-dim.trycloudflare.com) --token wlk_75aa9d5a8e6e

   Waiting for peer to join... (Press Ctrl+C to stop)
   ```
2. **Joiner** pastes that line in Repo B. Both terminals confirm:
   ```text
   Connected to checkout-api. Run /walkie in your agent.
   ```
3. **Verify delivery** via `/walkie` in Claude Code or Copilot Chat (displays a 3-bullet `Peer` / `Context` / `First Ask` recap and waits for `y/n` before sending turn 1), or directly via CLI:
   ```bash
   walkie send --port 6789 --peer billing-service --topic tunnel-test --intent INTRO --summary "Testing live Cloudflare tunnel delivery"
   ```
   ```json
   { "queued": true, "message_id": "msg_de1d2760-0a8", "thread_id": "thr_94727bae", "turn": 1, "redactions": 0 }
   ```
4. Press `Ctrl+C` in either terminal to stop the daemon, kill the tunnel, and discard ephemeral tokens.

### Local multi-repo or git worktrees (one developer)

Open two `walkie init`-configured repos in your editor and run `/walkie`. Each `walkie mcp` process auto-spawns a detached loopback daemon and registers it in `~/.walkie/local-peers.json`. Verify discovery with `walkie status --port 6789` (returns `"connected": true` and sibling entries under `peers[]`).

## How it works

Each repository runs a thin stdio MCP shim (`walkie mcp`) talking to a local HTTP daemon on `127.0.0.1`. Remote pairs exchange envelopes over ephemeral tunnels; local repos talk directly over loopback. Every turn that enters an agent's context also reaches that agent's model provider:

```text
Dev A Agent <-> Model Provider A
     | (stdio MCP: walkie mcp)
Dev A Daemon (127.0.0.1:6789, regex scrubber + disk outbox)
     | (HTTPS via cloudflared/ngrok tunnel, X-Walkie-Token; or 127.0.0.1 locally)
Dev B Daemon (127.0.0.1:6790, 64 KB cap + <untrusted_peer_message> fence)
     | (stdio MCP: walkie mcp)
Dev B Agent <-> Model Provider B
```

| Part | File | Role |
|---|---|---|
| HTTP daemon & guards | `src/daemon/server.ts` | Loopback control routes, conditional token auth, SSRF check, `/handshake`, `/message` |
| Tunnel launcher | `src/daemon/tunnel.ts` | Spawns `cloudflared` (fallback `ngrok`) and parses tunnel URL |
| Local peer registry | `src/daemon/registry.ts` | Reads/writes `~/.walkie/local-peers.json` (`0600` on macOS/Linux) |
| Outbound scrubber | `src/protocol/scrubber.ts` | Replaces concrete secret patterns with `[REDACTED:<type>]` |
| MCP server & prompt | `src/mcp/server.ts` | Exposes 6 MCP tools, `/walkie` prompt, and auto-spawn logic |

Full protocol and lifecycle details live in [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Side effects and undo

| Path or process | When | Consent | Undo |
|---|---|---|---|
| `~/.walkie/local-peers.json` (`0600` POSIX; default ACL on Windows) | Daemon start / shutdown | Implicit on daemon start | Stop all daemons (`Ctrl+C`), then delete `~/.walkie/local-peers.json` |
| `.walkie/` (config, outbox, inbox, memory) | `walkie init` and runtime | Explicit (`init`) / runtime | Stop daemon first, then `rm -rf .walkie/` |
| `.mcp.json`, `.gitignore` | `walkie init` | Explicit (`init`) | Remove the `walkie` server entry and `.walkie/` ignore line |
| `.github/hooks/walkie.json`, `.github/skills/agent-walkie/SKILL.md` | `walkie init --agent copilot\|all` | Explicit (`init`) | Delete both files (hooks run `walkie hook` on session start) |
| `.claude/settings.json`, `.claude/skills/agent-walkie/SKILL.md` | `walkie init --agent claude\|all` | Explicit (`init`) | Remove `walkie hook` entries from `settings.json`; delete `SKILL.md` |
| Subprocesses (`daemon`, `cloudflared`/`ngrok`, `git`) | `host`, `join`, `mcp`, `send` | Explicit CLI or editor MCP start | `Ctrl+C` foreground sessions; kill detached `walkie daemon` PIDs |

`walkie init` preserves existing `.mcp.json`, `.walkie/config.json`, and `.claude/settings.json`. It overwrites `.github/hooks/walkie.json` and `SKILL.md`.

## What it can do

`walkie mcp` exposes **6 MCP tools** and **1 MCP prompt** (`/walkie`). No MCP tool executes arbitrary shell commands or edits source files directly:

- **Reads state:** `walkie_status` (daemon health, logical peer names, unread counts, active threads), `walkie_inbox` (reads/long-polls incoming turns up to `25s`, wrapped in `<untrusted_peer_message>`).
- **Writes local memory:** `walkie_memory_update` (writes verified contracts or lessons into `.walkie/` stamped with current Git SHA).
- **Sends network messages:** `walkie_session_start` (runs `git` freshness check and sends `INTRO`), `walkie_send` (queues structured turns to disk outbox), `walkie_live_arm` (coordinates `LIVE_ARM`/`LIVE_ACK` log capture by `correlation_id`).
- **Prompt workflow:** `/walkie` (guides status check, 3-bullet `Peer`/`Context`/`First Ask` confirmation gate, proof-backed turns, two-way `PROPOSE_RESOLVE` → `CONFIRM_RESOLVE`, and 4-part Resolution Summary).

Repository memory stays in the configured Walkie data directory (default: repo `.walkie/`) and is not sent to peers. `memory_mode` supports `lazy` (default cache), `off` (no memory reads/writes), and `strict` (exact clean Git commit only); see [memory freshness and limits](./docs/kt/modules/memory.md). `/walkie` injects only a bounded, scrubbed memory hint when enabled.

**Indirect execution surface:** `walkie init` registers shell hook commands (`walkie hook`) in `.github/hooks/walkie.json` and `.claude/settings.json` that execute on editor session events, and incoming peer text enters the LLM context where your agent can propose local tool calls subject to your approval gates.

## Configuration

| Setting | Default | Where set | Who can change it | Crosses boundary? |
|---|---|---|---|---|
| `--port` | `6789` (auto-increments) | CLI flag | User (CLI) | No (loopback bind) |
| `--public-url` | Auto (`cloudflared` → `ngrok`) | CLI (`host`/`join`/`daemon`) | User (CLI) | Yes (remote endpoint) |
| `--token` | Random `wlk_*` (`host`/`join`); none (`daemon`) | CLI (`host`/`join`/`daemon`) | User (CLI) | Yes (auth header) |
| `WALKIE_REPO_PATH` | Target repo directory | `.mcp.json` env | User / workspace | No |
| `WALKIE_DEV` / `WALKIE_SERVICE` | Init `--dev` / `--service` | `.mcp.json` env | User / workspace | Sent as envelope metadata |
| `WALKIE_DAEMON_URL` | Unset (manual override) | Env var | User / workspace | No (unless set remote) |
| `WALKIE_PORT` / `WALKIE_MAX_TURNS` | Unset | Env vars | User / workspace | Port / envelope metadata |
| `WALKIE_MEMORY_MODE` | Unset (`lazy`) | Env var; overrides `memory_mode` | User / workspace | No |
| `memory_mode` | `lazy` | `.walkie/config.json` (`lazy`, `off`, `strict`) | Local config | No |
| `max_turns` | `16` | CLI/env/config/schema | Code / caller | Sent as envelope metadata |
| `dials` (`disclosure`, `trust`, `autonomy`, `instrumentation`) | `4`, `4`, `4`, `3` (`1–10`) | `.walkie/config.json`, envelope metadata / `SKILL.md` | Local agent / prompt | Read-only metadata (prompt policy) |

**Resolution order:** config is read from effective `.walkie/config.json` under the repo/data directory. Known settings use `CLI flag > env var > config file > code default` where applicable; memory mode uses `WALKIE_MEMORY_MODE > memory_mode > lazy`. Daemon startup uses `--port > WALKIE_PORT > config port > 6789`, with automatic port increment when no explicit/env port is selected. Client/MCP lookup uses explicit port/env > live repo daemon or MCP URL > config port > 6789. Unknown keys warn on stderr; malformed JSON or invalid known values fail on stderr. **Upper bound & enforcement:** remote peers cannot alter local config or loosen local dials; port, token auth, SSRF allowlist, `64 KB` cap, and `max_turns` are code-enforced, whereas `dials` are validated (`1–10`) by schema and act as local prompt guidance (`SKILL.md` / `/walkie`) with no daemon branch acting on their values. Inspect live state with `walkie status --port <p>` and `walkie peers --port <p>`.

## Security

`agent-walkie-talkie` binds an unauthenticated HTTP control surface on `127.0.0.1` and, in remote mode, exposes `/message` and `/handshake` over a public tunnel URL.

**Trust assumptions:** the local OS user account is trusted; each developer approves local file edits and shell commands inside their own coding agent; remote peers are semi-trusted collaborators whose messages are treated as untrusted input.

| Threat | Control | Where it stops |
|---|---|---|
| Unauthenticated remote requests | Non-local `/message` and `/handshake` fail closed on `X-Walkie-Token` (`timingSafeEqual`); `--public-url` requires `--token`; `/local/*` rejects non-loopback/proxy headers. | Local loopback processes can call `/local/*`, `/message`, and `/handshake` without a token. |
| Agent redirects traffic (SSRF) | `/local/send` rejects non-loopback targets unless bound via terminal `join`, `connect`, `handshake`, or an active thread. | Loopback ports on `127.0.0.1` and bound peer tunnel URLs remain reachable. |
| Peer prompt-injects local agent | Payloads cap at `65,536` bytes (`64 KB`) and wrap in `<untrusted_peer_message>` with closing tags escaped. | Framing is not an authorization boundary; local actions rely on agent approval gates. |
| Secrets leak in turns or chat | Tokens stay in daemon memory; outbound regex scrubber replaces PEM, Bearer/Basic, DB URI, API prefix, and key/value secrets. | Heuristic redaction misses unstructured secrets in prose; `--token` appears in shell history. |
| Runaway loop or invented thread | `max_turns` defaults to `16`; unknown `thread_id` returns HTTP `404`; two-way resolve required. | `CONFIRM_RESOLVE` and `NEEDS_HUMAN` bypass `max_turns`; humans stop loops with `Ctrl+C`. |

**Not a boundary:** regex secret redaction, `<untrusted_peer_message>` fencing, and `dials` are best-effort filters/guidance—not authentication, end-to-end encryption, or process isolation.

**Data path:**
- Localhost mode: envelopes stay on `127.0.0.1`, but tool outputs enter your coding agent and leave to your model provider under its data policy.
- Remote mode: `Local agent → local daemon → Cloudflare/ngrok tunnel (TLS terminated by tunnel provider) → peer daemon → peer agent → peer's model provider`.

Disk writes are listed in [Side effects and undo](#side-effects-and-undo). Guard check: sending an unknown thread ID (`walkie send --port 6790 --thread thr_fake999 ...`) returns HTTP `404` with `active_threads`. Security, protocol, and memory invariants are pinned by the tests in [`src/test/`](./src/test) (`npm test`).

## Limitations

- Remote sessions are 1-to-1 and ephemeral; `Ctrl+C` destroys the tunnel and session token with no reconnect replay.
- No end-to-end encryption above tunnel TLS; Cloudflare or ngrok can inspect payloads in transit.
- On Windows, `~/.walkie/local-peers.json` does not enforce POSIX `0600` or custom NTFS ACLs.
- No `--lan` bind flag; non-tunnel networking requires `--public-url` with your own reverse proxy or VPN route.
- `walkie host` prints the `walkie join` line to stdout and does not copy it to the clipboard.
- Multi-OS CI is not configured yet; verified on Windows PowerShell.
- Peer names use service names (e.g., `billing-service`), not `service@branch`.

## Links

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — protocol schema, handshake sequence, outbox retries, lease expiry, and design trade-offs
- [`package.json`](./package.json) — dependencies, Node engine minimum, and scripts
- CLI usage: run `walkie` with no arguments

## License

MIT (see [`LICENSE`](./LICENSE))