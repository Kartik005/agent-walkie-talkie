# Slice 2 Complete -> `0.3.0` Launch Handoff (`feat/v1.3`)

## Current State
- **Slice 1 + Slice 2 complete** on `feat/v1.3`: zero-token `walkie watch`, locked same-repo registry, `walkie brief`, WT-06 scrubber hardening, WT-11 dial removal, WT-01 local-secret + HTTP hardening, WT-02 pinned callbacks + `redirect: "error"`, WT-03 `<untrusted_peer_message>` fencing, hallucinated `thread_id` 404 checks, and Claude `Stop`-hook auto-continuation.
- **Test Status:** `npm test` passes **51/51** across 7 suites (`v1.2`, `v1.3`, `memory`, `brief`, `scrubber`, `security`, `stop-hook`), plus root `SECURITY.md`.

## Immediate Next Sequence (Pre-`0.3.0`)
1. Run a live **Hydrogen ↔ Copilot** debugging session on the hardened `feat/v1.3` build and capture sanitized session logs/behavior.
2. Execute one dedicated documentation pass on `README.md`, `ARCHITECTURE.md`, and `docs/kt/00-BASE.md`..`02-STATE.md` grounded in the live session and verified `SECURITY.md`.
3. Tag & publish `agent-walkie-talkie@0.3.0` on npm.

## Deferred to `0.4.0`
- Single-use join tokens (`WT-24`), exact-payload human approval (`WT-21`/`WT-27`), receive-side turn/thread budgets (`WT-28`), `LIVE_ARM` `log_path` allowlists (`WT-31`), and E2E/relay transport (`WT-50`).
