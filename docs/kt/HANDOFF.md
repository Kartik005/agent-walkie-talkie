# Slice 2 Kickoff Handoff (`feat/v1.3`)

## Current State
- Slice 1 (`405647b`) shipped zero-token `walkie watch` + `/local/events`, locked same-repo registry, `UNREAD` preservation, `500` retryability + `last_error`, 50-item `dirty_files` cap, portable `init`, and Antigravity support (32/32 tests pass).
- This handoff adds the `docs/kt/` CTO pack and `walkie brief` CLI bundler so CTO context transfers cleanly without browser automation.

## Open CTO Decisions Needed for Slice 2
1. **WT-01 control-plane hardening:** Ship local-secret + `Origin`/`Host`/`Content-Type` header checks first, or move `/local/*` directly onto a UDS (`0600`) / Windows named pipe while keeping TCP solely for token-gated `/handshake` + `/message`?
2. **WT-11 dials:** Delete the 4 unused 1–10 dial sliders completely, or replace them with a single daemon-enforced local policy config?
3. **Stop-hook continuation:** Enable blocking `Stop` hook waits (`120–300s` with `stop_hook_active` guard) in Slice 2 for Claude Code + Copilot parity, or defer Copilot parity if hook events differ?

## Next Target Files (Slice 2)
- `src/daemon/server.ts` — WT-01 auth/UDS/header checks, WT-02 allowlist/`tokenResolver`, WT-03 fencing.
- `src/daemon/store.ts` — WT-02 `callback_url` binding + `redirect: "error"`.
- `src/protocol/scrubber.ts` — WT-06 `\b` `.env` keys, last-`@` URI password, `\n` guard, dead `RULES[1]` fix.
- `src/mcp/server.ts` & `src/adapters/hook.ts` — WT-03 fencing (`walkie_status`, `live_arm collect`), Stop-hook blocking + timeout.
- `src/protocol/schema.ts` & `src/config.ts` — WT-11 dial removal/policy decision.
