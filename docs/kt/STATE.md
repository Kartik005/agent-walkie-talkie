# Project State (`feat/v1.3` — Pre-`0.3.0` Milestone B2)

- **Branch / Base:** `feat/v1.3` (Slice 1 `405647b`, Slice 2 `e0299a5`–`c36a3c7`, Milestone A & B1 complete) on top of `v1.2.0` (`e8ec100`).
- **Verified Tests:** `npm test` passes **52/52** across **6** TAP suites (`7` test files: `v1.2`, `v1.3`, `memory`, `brief`, `scrubber`, `security`, `stop-hook`) using `WALKIE_REGISTRY_DIR` isolation.
- **Docs & KT Consolidation:** `README.md` (`233` lines; Security `22` lines), `ARCHITECTURE.md`, `SECURITY.md`, and `SKILL.md` are synced; legacy `00-BASE.md`..`02-STATE.md` and `HANDOFF.md` retired; `docs/kt/` locked to `CTO.md`, `ROADMAP.md`, `STATE.md`, `DECISIONS.md`, `MAP.md`.

## Shipped in Slice 1 & 2 (`v1.3`)
- **Zero-token wait & registry locking:** Per-thread monotonic `seq`, `GET /local/events`, `walkie watch --thread <id>`, 200-event retention cap, 2-empty-poll `polling_budget_hint`, `{pid, token}` lockfile (`registry.ts`).
- **Routing & visibility:** Duplicate `peer_name` disambiguation (`name@host`) + `409`, `UNREAD` preservation, `500` retryability + `last_error`, 50-item `dirty_files` cap, portable `walkie init`, `walkie brief`.
- **WT-01/02/03/06/11 & Claude `Stop` Hook:** `<dataDir>/local-secret` (`0600` POSIX) + `Host`/`Origin`/proxy guards; `publicUrl` `X-Walkie-Token` + `https://`; pinned `thread.peer_url` + `redirect: "error"`; `<untrusted_peer_message>` fencing + 404 on unknown `thread_id`; scrubber fixes; dials removed; `Stop` timeout `210`s (`180`s wait) with `stop_hook_active` guard.

## Shipped in Milestone A & B1 (+ Live Capture)
- **Live 4-Turn Session (`thr_41e2d7bb`):** Verified `order-api` ↔ `invoice-svc` (`INTRO` -> `EVIDENCE` -> `PROPOSE_RESOLVE` -> `CONFIRM_RESOLVE` in `14`s via `walkie watch`).
- **Milestone A (`mcp/server.ts`, `SKILL.md`, `v1.3.test.ts`):** Added `mode: z.enum(["preview", "send"]).default("preview")`, `scope`, and `selected_bugs` to `walkie_session_start` (still 6 tools); `preview` performs 0 `/local/send` calls and returns a 4-field Pre-Send Recap + stop instruction; aligned `/walkie` and `SKILL.md` with multi-bug scoping (`Bug A`, `Bug B`, …) and `y`/`n` confirmation gate.
- **Milestone B1 (`README.md`) & `brief.ts`:** Applied Q1–Q8 + preview-gate alignment in `README.md`; wired `CTO.md` + `ROADMAP.md` into `walkie brief`.

## Immediate Next Step
- 2-bug conversation eval -> Milestone C (`npm pack --dry-run`, merge `feat/v1.3` -> `main`, tag `v0.3.0`, `npm publish`, `npx` smoke test).

## Deferred to `0.4.0` / `v1.4`
- UDS/Named Pipe control (`WT-01`), single-use join tokens (`WT-24`), `walkie approve` (`WT-21`/`WT-27`), receive-side budgets (`WT-28`), `peer_id`-bound resolve (`WT-29`), `LIVE_ARM` allowlists/`traceparent` (`WT-31`), `audit.ts` v2 (`WT-53`), BYO transport (`WT-50`).
