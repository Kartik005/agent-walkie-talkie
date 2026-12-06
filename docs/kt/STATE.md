# Project State (`feat/v1.3` — Slice 1 + Slice 2 Complete)

- **Branch / Base:** `feat/v1.3` (Slice 1 `405647b`, CTO pack `206a9f5`, Pass 2A `e0299a5`, Pass 2B + 2C complete) on top of `v1.2.0` (`e8ec100`).
- **Verified Tests:** `npm test` passes **51/51** across 7 suites (`v1.2`, `v1.3`, `memory`, `brief`, `scrubber`, `security`, `stop-hook`) using `WALKIE_REGISTRY_DIR` test isolation.
- **Note:** Only `STATE.md`, `DECISIONS.md`, `MAP.md`, `HANDOFF.md`, and root `SECURITY.md` reflect current `feat/v1.3`; `README.md`, `ARCHITECTURE.md`, and `00-BASE.md`..`02-STATE.md` await the dedicated doc pass.

## Shipped in Slice 1 (`405647b`, `206a9f5`)
- **Zero-token wait & registry locking:** Per-thread monotonic `seq`, `GET /local/events`, `walkie watch --thread <id>`, 200-event retention cap, 2-empty-poll `polling_budget_hint`, `{pid, token}` lockfile (`registry.ts`) keyed by `(repo_root, data_dir)`.
- **Routing, visibility & CTO brief:** Duplicate `peer_name` disambiguation (`name@host`) + `409`, `UNREAD` preservation, `500` retryability + `last_error`, 50-item `dirty_files` cap, portable `walkie init` (Claude/Copilot/Antigravity), `walkie brief`.

## Shipped in Slice 2 (Pass 2A / 2B / 2C)
- **WT-01 Control & Remote Auth (`auth.ts`, `server.ts`):** `<dataDir>/local-secret` (`0600` POSIX) + `crypto.timingSafeEqual`; loopback-only, proxy-header, `Host`, `Origin`/`Referer`, and JSON `Content-Type` enforcement; `publicUrl` requires `X-Walkie-Token` even over loopback, rejects non-`https://` (unless loopback), and blocks `x-forwarded-proto: http`.
- **WT-02 Pinning & SSRF (`store.ts`, `server.ts`):** `thread.peer_url` bound once on handshake/creation (conflicting `callback_url` ignored); `sessionToken` fallback dropped from `tokenResolver`; `redirect: "error"` on all outbound `fetch` calls.
- **WT-03 Fencing (`mcp/server.ts`, `hook.ts`):** `<untrusted_peer_message>` fencing across `walkie_status`, `walkie_inbox`, `walkie_live_arm collect` (nested tags escaped); hallucinated `thread_id` returns `404` across send/inbox/watch; count-only hooks and safe 404/409 errors.
- **WT-06 & WT-11 (`scrubber.ts`, `schema.ts`, `config.ts`):** Prefixed `.env` keys, horizontal separator guard, quoted space values, last-`@` URIs, `github_pat_`, live `isAlreadyRedacted`; removed all 4 advisory 1–10 dials.
- **Claude `Stop` Continuation (`hook.ts`, `init.ts`):** `.claude/settings.json` `Stop` timeout `210`s; zero-latency fast exit when offline or no active threads; `/local/events` wait up to `180`s; `<dataDir>/stop-hook-state.json` `stop_hook_active` loop guard; root `SECURITY.md`.

## Immediate Next Step
- Live **Hydrogen ↔ Copilot** session capture -> dedicated `README.md` / `ARCHITECTURE.md` / `00-BASE`..`02-STATE` doc pass -> publish `0.3.0` on npm.

## Deferred to `0.4.0` / `v1.4`
- Single-use join tokens (`WT-24`), exact-payload human approval (`WT-21`/`WT-27`), receive-side turn/thread budgets (`WT-28`), `peer_id`-bound resolve (`WT-29`), `LIVE_ARM` `log_path` allowlists (`WT-31`), E2E/relay transport (`WT-50`), `audit.ts` v2 (`WT-53`).
