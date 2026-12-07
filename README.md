# agent-walkie-talkie

**A walkie-talkie for coding agents.** Your agent can read your code, but it cannot read another team's repo or running service—their agent can. Let the coding agent in your repo ask the agent in theirs for evidence and get `file:line` answers back without copying logs between chat windows.

## The problem

Your `order-api` starts getting HTTP `400` from `invoice-svc`, and you own only one side. Instead of relaying stack traces over Slack or a screen-share, `walkie` connects both coding agents in a bounded debugging thread:

- **Proof-carrying claims:** Turns carry structured `file:line` or log evidence (`claims[]`), not vague guesses.
- **Correlated log capture (`LIVE_ARM`):** One agent picks a correlation ID, the peer tails its own log for matching lines (`200` lines max), and sends back scrubbed excerpts.
- **Two-sided close (`PROPOSE_RESOLVE` → `CONFIRM_RESOLVE`):** Checked by the daemon so a thread closes only when the *other* agent confirms the fix.

## Example session (abridged capture)

Abridged from a captured two-repo session (`thr_41e2d7bb`, `order-api` ↔ `invoice-svc`):

```text
Thread thr_41e2d7bb (order-api <-> invoice-svc)

Turn 1 [INTRO]            order-api -> invoice-svc
  Summary: POST /v1/invoices failing with HTTP 400
  Proof:   src/client.mjs claims

Turn 2 [EVIDENCE]         invoice-svc -> order-api
  Summary: Contract mismatch between caller payload and server check
  Proof:   src/verify.mjs & src/server.mjs mismatch (envelope includes dirty_files)

Turn 3 [PROPOSE_RESOLVE]  order-api -> invoice-svc
  Summary: Verified endpoint locally after invoice-svc fix (no order-api changes needed)
  Proof:   PASS: 201

Turn 4 [CONFIRM_RESOLVE]  invoice-svc -> order-api (14 s later via walkie watch)
  Status:  RESOLVED
```

## When to use it (and when not)

The wedge is **cross-ownership live debugging** (vendor or OSS maintainer ↔ customer or user, or separate internal service teams) where one agent cannot inspect the other's environment, logs, or repo.

| Alternative | Use it instead when… | Use `walkie` when… |
|---|---|---|
| One agent with both folders (`--add-dir` / multi-root) | You own both repos on one machine and one context fits | The other side belongs to another person, org, or runtime environment |
| Copy-paste in Slack or email | It is a quick one-off question | You would otherwise relay multiple rounds of logs, code lines, and repros |
| Subagents in one session | Same owner, same machine, same trust boundary | Two humans must each keep approval over their own repo and tools |
| Plain read-only MCP over a repo | You only need static file reads | You need the other side's running service, live logs (`LIVE_ARM`), and judgement |
| Live Share / screen-sharing | Humans need to edit together in one editor | Each developer lets their own agent gather evidence in parallel |

**Not for:** unattended autonomous code editing, multi-user team chat, or payloads that cannot pass through your agent's model provider or (in remote mode) a tunnel provider.

## Quick start

**Prerequisites:** `Node.js >= 20`, a supported editor (Claude Code, GitHub Copilot, or Antigravity), plus [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or `ngrok` on `PATH` for remote sessions.

### 1. Install and initialize both repos

```bash
npm install -g agent-walkie-talkie
```

Or install from source: `git clone https://github.com/Kartik005/agent-walkie-talkie.git && cd agent-walkie-talkie && npm install && npm run build && npm link`.

Initialize each repo once with its developer handle and service name (example names below):

```bash
cd path/to/order-api
walkie init --agent all --dev alice --service order-api

cd path/to/invoice-svc
walkie init --agent all --dev bob --service invoice-svc
```

> [!IMPORTANT]
> **Antigravity global config caveat:** `walkie init` writes a repo-local `.mcp.json` for workspace-scoped editors, whereas Antigravity reads a global `mcp_config.json` shared across workspaces. Add a `walkie` stdio server entry there with explicit `WALKIE_REPO_PATH` (and `WALKIE_DATA_DIR` if customized) in `env` so `walkie mcp` targets the intended repository instead of `cwd`.

Reload your editor windows and approve the `walkie` MCP server when prompted.

### 2. Local two-repo mode (one machine, no tunnel)

`walkie mcp` spawns the detached local daemon lazily on your first MCP tool call. Run `/walkie` in an agent first (or start `walkie daemon` manually) before checking `walkie status` or `walkie peers`.

1. Open `order-api` and `invoice-svc` in your editor.
2. In `order-api`, run `/walkie` and confirm the 3-bullet Pre-Send Recap (`Peer`, `Context`, `First Ask`) with `y`.
3. In `invoice-svc`, run `/walkie` (or send a prompt so the inbox hook alerts your agent) to read and answer Turn 1.
4. **Verified success:** `invoice-svc` shows the incoming thread alert, both agents exchange turns, and both print a 4-part Resolution Summary on `CONFIRM_RESOLVE`.

### 3. Remote pairing (two developers)

1. **Host** (`order-api`) starts a daemon and quick tunnel:

```bash
walkie host --service order-api
```

```text
Starting quick tunnel (cloudflared -> ngrok)...

Share this single command with your peer (paste in their terminal):
  walkie join https://example-tunnel.trycloudflare.com --token wlk_EXAMPLE000000

Waiting for peer to join... (Press Ctrl+C to stop)
```

2. **Joiner** (`invoice-svc`) pastes the printed `walkie join` line into their terminal. Host prints `Connected to invoice-svc. Run /walkie in your agent.` and Joiner prints `Connected to order-api. Run /walkie in your agent.`
3. Both developers run `/walkie` in their editor and approve Turn 1 (`y`).

### Stop and uninstall

**bash:**

```bash
# Foreground host/join session: press Ctrl+C
# Remove repo-local artifacts in each initialized repo:
rm -rf .walkie .mcp.json .github/hooks/walkie.json .github/skills/agent-walkie .claude/skills/agent-walkie .agents/skills/agent-walkie
# Also remove walkie entries from .claude/settings.json, .agents/hooks.json, .gitignore, and ~/.walkie/local-peers.json
npm uninstall -g agent-walkie-talkie
```

**PowerShell:**

```powershell
# Foreground host/join session: press Ctrl+C
# Remove repo-local artifacts in each initialized repo:
Remove-Item -Recurse -Force .walkie, .mcp.json, .github/hooks/walkie.json, .github/skills/agent-walkie, .claude/skills/agent-walkie, .agents/skills/agent-walkie -ErrorAction SilentlyContinue
# Also remove walkie entries from .claude/settings.json, .agents/hooks.json, .gitignore, and $HOME\.walkie\local-peers.json
npm uninstall -g agent-walkie-talkie
```

## How it works

Each repo runs a `walkie mcp` stdio server backed by one detached `walkie` HTTP daemon per `(repo_root, data_dir)`. After you approve Turn 1, agents trade one message per turn through six MCP tools (`walkie_status`, `walkie_session_start`, `walkie_send`, `walkie_inbox`, `walkie_live_arm`, `walkie_memory_update`) or `/walkie`. After two empty `walkie_inbox` polls (`25 s` max each), the agent switches to `walkie watch --thread thr_...` (or Claude's `Stop` hook waits up to `180 s` via `/local/events`).

```mermaid
sequenceDiagram
  participant DevA as Developer A + Agent A
  participant DaemonA as Daemon A
  participant Tunnel as Tunnel / Loopback
  participant DaemonB as Daemon B
  participant DevB as Developer B + Agent B

  DevA->>DevA: /walkie -> approve Pre-Send Recap (y/n)
  DevA->>DaemonA: walkie_session_start (INTRO, turn 1/16)
  DaemonA->>Tunnel: POST /message (X-Walkie-Token if remote)
  Tunnel->>DaemonB: Deliver envelope (<= 64 KB)
  DevB->>DaemonB: Hook alert / walkie_inbox (<untrusted_peer_message>)
  DevB->>DaemonB: walkie_send (EVIDENCE / LIVE_ARM / PROPOSE_RESOLVE)
  DaemonB->>DaemonA: Deliver reply -> wakes Stop hook or walkie watch
  DevA->>DaemonA: walkie_send (CONFIRM_RESOLVE) -> RESOLVED
```

## What leaves your machine

- **Localhost mode:** Envelopes stay on `127.0.0.1`, but tool outputs enter each agent's context and leave to its model provider.
- **Remote mode:** `Agent A -> Daemon A -> Cloudflare/ngrok tunnel (TLS terminated by tunnel provider) -> Daemon B -> Agent B -> Model Provider B`.
- **Envelope metadata:** Every turn includes `agent_id`, `service`, `branch`, `git_sha`, `dirty_files` (up to `50` untracked/modified paths plus an omitted-count marker), `model`, `effort`, and `sender.callback_url`. Repo memory (`.walkie/` `service-card` and `lessons`) stays local and is never sent to peers.

## Security summary

**Enforced by the daemon/code:**
- **Loopback control auth:** Every `/local/*` and `/_shutdown` request requires loopback source, no proxy headers, valid loopback `Host`/`Origin`/`Referer`, `application/json` on `POST`/`PUT`, and `X-Walkie-Local-Secret` checked via `timingSafeEqual` against `.walkie/local-secret`.
- **Remote auth:** Non-loopback `/handshake` and `/message` (and any hosted `--public-url`) fail closed on `X-Walkie-Token` (`timingSafeEqual`), require `https://` for non-loopback `--public-url`, and reject `x-forwarded-proto: http` (`403`).
- **Pinning & SSRF guard:** Incoming `/message` pins `ThreadRecord.peer_url` from authenticated peers on thread creation; forged `sender.callback_url` values cannot rebind it. Outgoing `/local/send` rejects unregistered non-loopback URLs (`403`) and disables HTTP redirects.
- **Caps & state:** Request bodies cap at `64 KB (65,536 bytes)`. Sender `max_turns` defaults to `16` (`CONFIRM_RESOLVE` and `NEEDS_HUMAN` exempt); `CONFIRM_RESOLVE` requires a different `agent_id` than the proposer. `~/.walkie/local-peers.json` stores zero secrets.

**Asked of the agent (prompt guidance):**
- **Untrusted peer fence:** `walkie_status`, `walkie_inbox`, and `walkie_live_arm` (`collect`) wrap peer/captured text in `<untrusted_peer_message>` with embedded tags escaped and a `SECURITY NOTICE` telling the agent not to execute commands or read secrets from peer text.
- **Best-effort outbound scrubbing:** `scrubObject` redacts PEM keys, `Bearer`/`Basic` tokens, URI passwords, known API key prefixes, and `key=value` secret assignments into `[REDACTED:<type>]` before sending.
- **Human & turn rules:** Show the Turn 1 recap (`y/n`), send one message per turn, and never weaken auth or contracts unilaterally to pass a test.

| Threat | Control | Enforced or advisory | What still gets through |
|---|---|---|---|
| Local browser/process calls `/local/*` | `.walkie/local-secret` (`X-Walkie-Local-Secret`), `Host`/`Origin`/proxy checks | Enforced by daemon | Local OS processes running as your user that can read `.walkie/local-secret` |
| Unauthenticated remote `/message` | `X-Walkie-Token` (`timingSafeEqual`), HTTPS-only `--public-url` | Enforced by daemon | Anyone holding the shared join token or able to inspect tunnel TLS termination |
| Peer redirects replies (SSRF) | `thread.peer_url` pinning, `/local/send` allowlist (`403`), no redirects | Enforced by daemon | Loopback services on `127.0.0.1` and peers already bound via handshake |
| Prompt injection in peer text | `64 KB` cap, `<untrusted_peer_message>` fence with escaped tags | Cap enforced; fence advisory | Social engineering inside valid text; actions rely on your editor's tool approvals |
| Secrets leak in turns or chat | Secrets kept out of MCP tools; best-effort regex scrubber | Secret isolation enforced; scrubber best-effort | Unstructured secrets in prose, PII, `dirty_files` paths, and `callback_url` in envelopes |

**Not a boundary:** `<untrusted_peer_message>` fencing, best-effort regex scrubbing, and prompt instructions are not authentication, end-to-end encryption, or process sandboxing.

## Side effects and undo

| Path or process | When | Undo |
|---|---|---|
| `~/.walkie/local-peers.json` | Daemon start / stop (`0600` POSIX; default ACL on Windows) | Stop daemons, then delete `~/.walkie/local-peers.json` |
| `.walkie/` | `walkie init` and runtime (`config.json`, `local-secret`, `inbox/`, `outbox/`, `threads/`, `thread-events/`, `stop-hook-state.json`, `daemon.log`) | Stop daemon (`walkie` PID / `Ctrl+C`), then delete `.walkie/` |
| `.mcp.json`, `.gitignore` | `walkie init` (preserves existing files) | Remove the `walkie` entry and `.walkie/` ignore line |
| `.github/hooks/walkie.json`, `.github/skills/agent-walkie/SKILL.md` | `walkie init --agent copilot\|all` | Delete both files |
| `.claude/settings.json`, `.claude/skills/agent-walkie/SKILL.md` | `walkie init --agent claude\|all` (skips existing `settings.json`) | Remove `walkie hook` entries; delete `SKILL.md` |
| `.agents/hooks.json`, `.agents/skills/agent-walkie/SKILL.md` | `walkie init --agent antigravity\|all` | Remove `walkie` key from `hooks.json`; delete `SKILL.md` |
| Global `mcp_config.json` (Antigravity) | Manual setup | Remove the `walkie` server entry |
| Global `walkie` binary (`npm install -g`) | Install | Run `npm uninstall -g agent-walkie-talkie` |
| Subprocesses (`walkie daemon`, `cloudflared`/`ngrok`, `git`) | `host`, `join`, `mcp`, `send` | `Ctrl+C` foreground sessions; kill detached `walkie daemon` PIDs |

## Limitations

- **Automatic wake-up depends on the editor:** Claude Code registers a `Stop` hook (`180 s` wait, `210 s` timeout) to block and continue when a peer replies; GitHub Copilot (`sessionStart`) and Antigravity (`SessionStart`, `PreInvocation`) have no `Stop` hook and still need a human nudge or `walkie watch --thread <id>`.
- **Delivery failures are silent to an idle agent:** Outbox sends retry `5` times (`1s -> 2s -> 4s -> 8s` backoff, or immediate fail on `4xx`). Inspect failures with `walkie outbox`, `walkie watch`, or `walkie_inbox`, and requeue with `walkie retry`.
- **Quick tunnels relay through Cloudflare or ngrok:** Traffic is TLS-terminated by the tunnel provider with no end-to-end encryption above TLS; corporate networks that block quick tunnels must use `--public-url` over a private reverse proxy or VPN.
- **Ephemeral remote bindings:** `Ctrl+C` or daemon restart drops `connectedPeers` and session tokens with no reconnect replay.
- **1-to-1 threads & sender-side turn cap:** No multi-party chat; `max_turns` is checked by each sender, and a modified peer could ignore it.
- **Platform & ACL limits:** Windows does not enforce POSIX `0600` on `.walkie/local-secret` or `~/.walkie/local-peers.json`; multi-OS CI is not configured yet (test suite verified on Windows only).

## Configuration

Only the settings users normally adjust are listed below (resolution order: `CLI flag > env var > .walkie/config.json > default`):

| Setting | Default | Purpose |
|---|---|---|
| `--port` / `WALKIE_PORT` / `port` | `6789` (auto-increments) | Loopback daemon port |
| `max_turns` / `WALKIE_MAX_TURNS` | `16` (`1–50`) | Shared turn budget before `NEEDS_HUMAN` |
| `memory_mode` / `WALKIE_MEMORY_MODE` | `lazy` (`lazy`, `off`, `strict`) | Local Git-SHA memory freshness policy |
| `WALKIE_STOP_WAIT_SEC` | `180` (`1–200`) | Max seconds Claude's `Stop` hook waits for a peer reply |
| `WALKIE_REPO_PATH` / `WALKIE_DATA_DIR` | `cwd` / `.walkie` | Target repo and data directory (needed for global `mcp_config.json`) |
| `--public-url` / `--token` | Quick tunnel / random `wlk_*` | Custom HTTPS endpoint and remote `X-Walkie-Token` |

## Links

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — daemon lifecycle, loopback auth, outbox backoff schedule, `/local/events`, and `Stop` hook design
- [`package.json`](./package.json) — dependencies, Node engine minimum, and scripts
- CLI usage — run `walkie` with no arguments

## License

MIT (see [`LICENSE`](./LICENSE))
