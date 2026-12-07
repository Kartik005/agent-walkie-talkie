# Architecture & Product Decisions (`feat/v1.3`)

## ADR-01: `seq` + `/local/events` + `walkie watch` over Fake IDE Wake Webhooks
- **Chose:** Persistent monotonic `seq` per thread, `GET /local/events` long-poll with `next_action`, `walkie watch`, and a 2-empty-poll `polling_budget_hint`.
- **Rejected:** Fake IDE wake webhooks or pushing unsolicited MCP notifications expecting idle hosts to spawn turns.
- **Why:** Stdio MCP hosts cannot wake idle turns from server events, and model-side 25s poll loops waste tokens. `walkie watch` burns zero tokens and exits cleanly on arrival, terminal states, failure, or offline peer.

## ADR-02: Locked JSON/JSONL Store on Node `>=20` over SQLite
- **Chose:** File-per-record JSON/JSONL (`inbox/`, `outbox/`, `threads/`, `thread-events/`, `logs/`) plus `{pid, token}` locking with Windows `EPERM`/`EBUSY` retries (`registry.ts`).
- **Rejected:** `better-sqlite3` (C++ addon friction) and `node:sqlite` (requires Node `>=22.5+`).
- **Why:** Zero-native-dependency install on Node 20+ with two runtime dependencies (`@modelcontextprotocol/sdk`, `zod`) and 200-event bounded thread logs.

## ADR-03: `<dataDir>/local-secret` + Header Hardening over UDS/Named Pipe Split
- **Chose:** Dedicated `src/daemon/auth.ts` generating 32-byte hex `<dataDir>/local-secret` (`0600` POSIX) checked via `crypto.timingSafeEqual`, plus loopback IP, `Host`, `Origin`/`Referer`, and JSON `Content-Type` validation; secrets omitted from `local-peers.json`.
- **Rejected:** Moving `/local/*` exclusively to Unix domain sockets / Windows named pipes in `v1.3`.
- **Why:** Delivers equivalent protection against browser DNS rebinding, CSRF, and local token theft across Windows, macOS, and Linux without rewriting CLI/MCP HTTP transports.

## ADR-04: Delete Advisory 1–10 Dials (WT-11) & Harden Outbound Scrubber (WT-06)
- **Chose:** Remove `disclosure`, `trust`, `autonomy`, and `instrumentation` dials completely (`max_turns` + `memory_mode` retained, legacy `.walkie/config.json` keys tolerated), and fix prefixed `.env`, multiline `\n`, last-`@` URI, and `github_pat_` scrubber bugs.
- **Rejected:** Keeping unenforceable 1–10 prompt sliders or leaving `.env` newline leaks open.
- **Why:** Unenforced numbers gave false safety; real protocol bounds belong in daemon code and schemas.

## ADR-05: Asymmetric Auto-Continuation (Claude `Stop` Hook vs. `walkie watch`)
- **Chose:** Claude Code `Stop` hook blocks and waits up to `180`s (`timeout: 210` in `.claude/settings.json`) with `<dataDir>/stop-hook-state.json` + `stop_hook_active` loop guard; Copilot and Antigravity hooks stay non-blocking (`walkie watch` remains their wait path).
- **Rejected:** Long-blocking `SessionStart`/prompt hooks on Copilot or emitting raw peer text in hook stdout.
- **Why:** Only Claude Code exposes a continuation-blocking `Stop` hook; keeping `stop_hook_active` seq gating + WT-03 count-only output prevents infinite loops and prompt injection.

## ADR-06: Defer MCP Elicitation & Enforce Turn-1 Preview Gate + Freeze Memory
- **Chose:** Code-enforce Turn-1 Pre-Send Recap via `walkie_session_start` `mode: "preview"` default (0 `/local/send` calls until explicit `y`/`n` confirmation triggers `mode: "send"`, paired with multi-bug scoping in `/walkie` and `SKILL.md`), keep `docs/kt/` + `walkie brief`, and freeze `src/daemon/memory.ts` (`684` lines) for `0.3.0`.
- **Rejected:** MCP `elicitation` (auto-declined by VS Code Claude extension), browser scraping, or expanding `.walkie/` memory before core E2E validation.
- **Why:** Avoids client breakages while guaranteeing Turn-1 never sends unconfirmed `INTRO` messages and keeping focus on proven security boundaries.
