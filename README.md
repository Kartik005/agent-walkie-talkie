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

Use `walkie` when your agent needs answers or live logs from a repo, service, or machine it cannot inspect directly (vendor ↔ customer, OSS maintainer ↔ user, or separate service teams).

| Scenario | Better choice | Why |
|---|---|---|
| Both repos on one machine, same owner | One agent (`--add-dir` / multi-root) | One context sees everything without a second daemon |
| Quick one-off question | Copy-paste in Slack or email | Faster than initializing and pairing two repos |
| Same owner, same trust boundary | Subagents in one session | No separate human approval gate is needed |
| Static file reads only | Read-only MCP over a repo | No running service or `LIVE_ARM` log capture needed |
| Two humans editing in one editor | Live Share / screen-sharing | Shared cursor rather than parallel agent evidence |
| Separate owners or runtime environments | **`walkie`** | Each human keeps repo approval; agents trade proof |

**Not for:** unattended autonomous code editing, multi-user team chat, or payloads that cannot pass through your agent's model provider or (in remote mode) a tunnel provider.

## Quick start

**Prerequisites:** `Node.js >= 20`, a supported editor (Claude Code, GitHub Copilot, or Antigravity), plus [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or `ngrok` on `PATH` if using quick tunnels.

### 1. Install and initialize both repos

```bash
npm install -g agent-walkie-talkie
```

Or install from source: `git clone https://github.com/Kartik005/agent-walkie-talkie.git && cd agent-walkie-talkie && npm install && npm run build && npm link`.

Initialize each repo once (`order-api`/`alice` and `invoice-service`/`bob` below are replaceable example names):

```bash
cd path/to/order-api
walkie init --agent all --dev alice --service order-api

cd path/to/invoice-service
walkie init --agent all --dev bob --service invoice-service
```

> [!NOTE]
> **Antigravity multi-repo limitation:** Unlike workspace-scoped editors that read `.mcp.json`, Antigravity reads a single global `mcp_config.json`. Switching repos requires updating `WALKIE_REPO_PATH` (and `WALKIE_DATA_DIR` if customized) in that entry's `env`; dynamic workspace resolution is deferred post-0.3.0.

Reload your editor windows and approve the `walkie` MCP server when prompted.

### 2. Local two-repo mode (one machine, no tunnel)

`walkie mcp` spawns the detached local daemon lazily on your first MCP tool call. Run `/walkie` in an agent first (or start `walkie daemon` manually) before checking `walkie status` or `walkie peers`.

1. Open `order-api` and `invoice-service` in your editor.
2. In `order-api`, run `/walkie`. If multiple bugs are in chat, pick one when prompted; otherwise review the 4-field Pre-Send Recap (`Peer`, `Scope / Selected Bug(s)`, `Context`, `First Ask`) from `walkie_session_start` (`mode: "preview"`) and reply `y` to send (`mode: "send"`).
3. In `invoice-service`, run `/walkie` (or send a prompt so the inbox hook alerts your agent) to read and answer Turn 1.
4. **Verified success:** `invoice-service` shows the incoming thread alert, both agents exchange turns, and both print a 4-part Resolution Summary on `CONFIRM_RESOLVE`.

### 3. Remote pairing (two developers)

**Path A — Quick tunnel (zero config via `cloudflared`, fallback `ngrok`):**

```bash
# Host (order-api)
walkie host --service order-api
```

```text
Starting quick tunnel (cloudflared -> ngrok)...

Share this single command with your peer (paste in their terminal):
  walkie join https://example-tunnel.trycloudflare.com --token wlk_EXAMPLE000000

Waiting for peer to join... (Press Ctrl+C to stop)
```

Joiner (`invoice-service`) pastes the printed `walkie join` line in their terminal. Host prints `Connected to invoice-service. Run /walkie in your agent.` and Joiner prints `Connected to order-api. Run /walkie in your agent.`, then both run `/walkie` and confirm Turn 1 (`y`).

**Path B — Bring your own HTTPS URL / private network (VPN or reverse proxy):**

```bash
# Host with your own HTTPS endpoint and shared token (or use `walkie daemon --public-url ... --token ...`)
walkie host --public-url https://order-api.example.com --token wlk_EXAMPLE000000 --service order-api

# Joiner with their own HTTPS endpoint
walkie join https://order-api.example.com --token wlk_EXAMPLE000000 --public-url https://invoice-service.example.com --service invoice-service

# Or attach a peer to an already-running local daemon
walkie connect https://invoice-service.example.com --token wlk_EXAMPLE000000 --label invoice-service
```

Press `Ctrl+C` to stop a foreground `walkie host` or `walkie join` session (see [Side effects and undo](#side-effects-and-undo) to remove files or uninstall).

## How it works

Each repo runs a `walkie mcp` stdio server backed by one detached `walkie` HTTP daemon per `(repo_root, data_dir)`. Six MCP tools power the session (`walkie_status`, `walkie_session_start`, `walkie_send`, `walkie_inbox`, `walkie_live_arm`, `walkie_memory_update`). `walkie_session_start` defaults to `mode: "preview"` to build the Pre-Send Recap without sending; after you confirm `y`, the agent calls `mode: "send"`, then waits via `walkie_inbox` (`25 s` max) and `walkie watch --thread thr_...` (or Claude's `Stop` hook up to `180 s` via `/local/events`).

```mermaid
sequenceDiagram
  participant DevA as Developer A + Agent A
  participant DaemonA as Daemon A
  participant Tunnel as Tunnel / Loopback
  participant DaemonB as Daemon B
  participant DevB as Developer B + Agent B

  DevA->>DevA: /walkie -> scope bug -> walkie_session_start (mode="preview") -> y/n
  DevA->>DaemonA: walkie_session_start (mode="send", INTRO, turn 1/16)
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
- **Caps & gate:** Request bodies cap at `64 KB (65,536 bytes)`; `walkie_session_start` defaults to `mode: "preview"` (0 `/local/send` calls until `mode: "send"`). Sender `max_turns` defaults to `16` (`CONFIRM_RESOLVE` and `NEEDS_HUMAN` exempt); `CONFIRM_RESOLVE` requires a different `agent_id` than the proposer. `~/.walkie/local-peers.json` stores zero secrets.

**Asked of the agent (prompt guidance):**
- **Untrusted peer fence:** `walkie_status`, `walkie_inbox`, and `walkie_live_arm` (`collect`) wrap peer/captured text in `<untrusted_peer_message>` with embedded tags escaped and a `SECURITY NOTICE` telling the agent not to execute commands or read secrets from peer text.
- **Best-effort outbound scrubbing:** `scrubObject` redacts PEM keys, `Bearer`/`Basic` tokens, URI passwords, known API key prefixes, and `key=value` secret assignments into `[REDACTED:<type>]` before sending.
- **Human & turn rules:** List multiple bugs (`Bug A`, `Bug B`, …) to scope first, show the Pre-Send Recap (`y`/`n`) before calling `mode: "send"`, send one message per turn, and never weaken auth or contracts unilaterally.

| Threat | Control | Enforced or advisory | What still gets through |
|---|---|---|---|
| Local browser/process calls `/local/*` | `.walkie/local-secret` (`X-Walkie-Local-Secret`), `Host`/`Origin`/proxy checks | Enforced by daemon | Local OS processes running as your user that can read `.walkie/local-secret` |
| Unauthenticated remote `/message` | `X-Walkie-Token` (`timingSafeEqual`), HTTPS-only `--public-url` | Enforced by daemon | Anyone holding the shared join token or able to inspect tunnel TLS termination |
| Peer redirects replies (SSRF) | `thread.peer_url` pinning, `/local/send` allowlist (`403`), no redirects | Enforced by daemon | Loopback services on `127.0.0.1` and peers already bound via handshake |
| Prompt injection in peer text | `64 KB` cap, `<untrusted_peer_message>` fence with escaped tags | Cap enforced; fence advisory | Social engineering inside valid text; actions rely on your editor's tool approvals |
| Secrets leak in turns or chat | Secrets kept out of MCP tools; best-effort regex scrubber | Secret isolation enforced; scrubber best-effort | Unstructured secrets in prose, PII, `dirty_files` paths, and `callback_url` in envelopes |

**Not a boundary:** `<untrusted_peer_message>` fencing, best-effort regex scrubbing, and prompt instructions are not authentication, end-to-end encryption, or process sandboxing.

## Side effects and undo

| Path or process | When | Undo / Uninstall |
|---|---|---|
| `~/.walkie/local-peers.json` | Daemon start / stop (`0600` POSIX; default ACL on Windows) | Stop daemons, then delete `~/.walkie/local-peers.json` |
| `.walkie/` | `walkie init` and runtime (`config.json`, `local-secret`, `inbox/`, `outbox/`, `threads/`, `thread-events/`, `stop-hook-state.json`, `daemon.log`) | Stop daemon (`walkie` PID / `Ctrl+C`), then delete `.walkie/` |
| `.mcp.json`, `.gitignore` | `walkie init` (preserves existing files) | Remove the `walkie` entry and `.walkie/` ignore line |
| `.github/hooks/walkie.json`, `.github/skills/agent-walkie/SKILL.md` | `walkie init --agent copilot\|all` | Delete both files |
| `.claude/settings.json`, `.claude/skills/agent-walkie/SKILL.md` | `walkie init --agent claude\|all` (skips existing `settings.json`) | Remove `walkie hook` entries; delete `SKILL.md` |
| `.agents/hooks.json`, `.agents/skills/agent-walkie/SKILL.md` | `walkie init --agent antigravity\|all` | Remove `walkie` key from `hooks.json`; delete `SKILL.md` |
| Global `mcp_config.json` (Antigravity) | Manual setup | Remove the `walkie` server entry |
| Global `walkie` binary (`npm install -g`) | Install | Run `npm uninstall -g agent-walkie-talkie` |
| Subprocesses (`walkie daemon`, `cloudflared`/`ngrok`, `git`) | `host`, `join`, `mcp`, `send` | `Ctrl+C` foreground sessions; stop detached `walkie daemon` / tunnel PIDs |

**Full repo cleanup + uninstall:**

```bash
# bash: stop foreground host/join with Ctrl+C and stop any detached walkie daemon / cloudflared / ngrok PIDs
rm -rf .walkie .mcp.json .github/hooks/walkie.json .github/skills/agent-walkie .claude/skills/agent-walkie .agents/skills/agent-walkie
# Also strip walkie entries from .claude/settings.json, .agents/hooks.json, .gitignore, global mcp_config.json, and ~/.walkie/local-peers.json
npm uninstall -g agent-walkie-talkie
```

```powershell
# PowerShell: stop foreground host/join with Ctrl+C and stop any detached walkie daemon / cloudflared / ngrok PIDs
Remove-Item -Recurse -Force .walkie, .mcp.json, .github/hooks/walkie.json, .github/skills/agent-walkie, .claude/skills/agent-walkie, .agents/skills/agent-walkie -ErrorAction SilentlyContinue
# Also strip walkie entries from .claude/settings.json, .agents/hooks.json, .gitignore, global mcp_config.json, and $HOME\.walkie\local-peers.json
npm uninstall -g agent-walkie-talkie
```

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
