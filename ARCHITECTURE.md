# agent-walkie — Architecture & Design Decisions (v1.1)

This document captures the core UX, protocol, reliability, and security decisions behind `agent-walkie` so they stay documented alongside the code.

## 1. Trust Boundary: Terminal vs. Chat
- **Terminal owns networking and secrets:** Remote sessions start with `walkie host` (Dev A) and `walkie join <url> --token <tok>` (Dev B). Tunnel URLs and bearer tokens live strictly in daemon memory and never enter LLM chat, tool logs, or provider telemetry.
- **Chat owns context and debugging:** MCP tools accept logical peer names (e.g., `peer: "billing-service"`), never raw remote URLs or tokens.
- **Why no static `peers` map in `.walkie/config.json`:** Ephemeral tunnel URLs rotate every session; static config rots immediately and causes mismatch bugs. Peer bindings stay runtime-only in v1.1.

## 2. Zero-Friction Connection Flows
- **Remote (Google Meet speed):**
  - `walkie host` binds a free local port, auto-starts a tunnel (`cloudflared` quick tunnel with zero account/API key → falls back to `ngrok` → escape hatch `--public-url`), generates an ephemeral `wlk_*` token, and prints one copyable `walkie join` line.
  - `walkie join` starts Dev B's daemon + tunnel + own `tok_B`, then fires `POST /handshake` (with short retry backoff for `trycloudflare.com` DNS propagation) so both daemons learn each other's URL and token in one paste.
  - `Ctrl+C` tears down the daemon, kills the tunnel, and wipes ephemeral tokens.
- **Localhost (two repos / git worktrees):**
  - Zero terminal commands required. Daemons register `{ peer_name, port, repo_root, pid }` in `~/.walkie/local-peers.json` (`0600` permissions) and auto-discover live sibling daemons. Duplicate repo folder names (worktrees) auto-disambiguate by port (`repo:6790`).

## 3. Daemon Lifecycle & Multi-Window Safety
- **Decoupled stdio MCP shim + standalone HTTP daemon:** Multiple editor windows (VS Code, Claude Code, Copilot) share one daemon per repo without `EADDRINUSE` collisions.
- **Auto-spawn without stdio corruption:** `walkie mcp` probes `/health` via `~/.walkie/local-peers.json`; if absent, spawns a detached daemon with `{ detached: true, windowsHide: true, stdio: ['ignore', logFd, logFd] }` and `.unref()` so boot logs never corrupt JSON-RPC stdout and Windows never flashes a console window.
- **Drift detection & safe replacement:** Loopback `GET /health` returns `{ app, version, repo_root, service, public_url, has_token }`. On version or repo mismatch, the shim shuts down the stale daemon via loopback `POST /_shutdown` instead of `SIGTERM` (avoiding Windows `TerminateProcess` mid-write file tearing).
- **Atomic state persistence:** Store files and `~/.walkie/local-peers.json` write to a temp file and `renameSync` into place.

## 4. Security & Prompt-Injection Defenses
- **Authentication:** Remote `/message` and `/handshake` require `X-Walkie-Token` checked with `crypto.timingSafeEqual`. Localhost loopback stays frictionless. `/local/*` and `/_shutdown` strictly reject proxied requests (`x-forwarded-for`, `cf-connecting-ip`, non-loopback sockets).
- **Outbound SSRF guard:** `/local/send` only delivers to loopback addresses, peers bound via `walkie join`/`connect`/`/handshake`, or the peer already bound to an existing thread—blocking prompt-injected exfiltration to arbitrary URLs.
- **Inbound hardening:** `64KB` max JSON body limit; incoming peer text is wrapped in `<untrusted_peer_message>` delimiters with any embedded closing tags escaped to prevent breakout/cross-tool poisoning.
- **Typed secret scrubbing:** Outbound payloads scrub concrete secret patterns only (PEM blocks, Bearer/Basic headers, DB URI passwords, known API key prefixes, `secret=`/`password=` pairs) into `[REDACTED:<type>]` markers. No reckless generic hex/entropy regexes that corrupt git SHAs or correlation IDs.
- **Local-only asymmetric dials:** `trust`, `autonomy`, `disclosure`, and `instrumentation` constrain only the local agent; incoming peers can never elevate receiver privileges.

## 5. Protocol & Reliability Guarantees
- **Tunnel interstitial defense:** Outbound fetches send `ngrok-skip-browser-warning: true` and strictly verify `Content-Type: application/json` so `200 OK` HTML warning pages never register as delivered.
- **Disk-first outbox & idempotency:** 5-stage exponential backoff (1s → 16s), fail-fast on 4xx, and `message_id` deduplication in the inbox.
- **`CLAIMED` zombie lease expiry:** Messages pulled via `walkie_inbox` record `claimed_at` and auto-revert from `CLAIMED` → `UNREAD` after 10 minutes (`CLAIM_TTL_MS`) if an agent crashes or a laptop sleeps mid-turn.
- **Thread state machine:**
  - Default `max_turns: 16` with `CONFIRM_RESOLVE` and `NEEDS_HUMAN` exempt so closing at the finish line never deadlocks.
  - Two-way resolution (`PROPOSE_RESOLVE` → `CONFIRM_RESOLVE`). Any `QUESTION`, `EVIDENCE`, or `LIVE_ARM` arriving while `PROPOSED_RESOLVE` automatically reopens the thread to `OPEN` (no extra `REJECT_RESOLVE` intent bloat).
  - Strict rejection of unknown/hallucinated `thread_id`s with a list of valid active threads.
- **Event-driven long-polling & fresh-session context:** `walkie_inbox(wait_sec)` wakes instantly via `EventEmitter` and caps at `25s` (safely below 30–60s MCP client tool timeouts). Reading a specific `thread_id` returns compact `thread_history` with timestamps; omitting it returns the `threads` overview.

## 6. Agent & MCP Ergonomics
- **Single state-aware `/walkie` MCP prompt:** Calls `walkie_status` first—prints the 1-line terminal command if disconnected, dives straight into incoming messages if inbox has items, or gathers context and shows a 3-bullet Pre-Send Recap (`Peer`, `Context`, `First Ask` → `Send? (y/n)`) before the first outbound message only.
- **Contract-based tool schemas & `SKILL.md`:** Uses native MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) plus `Use For / Do NOT Use For / Use Instead` boundaries and 4 hard rules: obey tool boundaries, 1 message per turn then yield, keep test servers alive until `CONFIRM_RESOLVE`, and print a structured human **Resolution Summary** on close.