# Project State (`v1.2.0` + `feat/v1.3` Slice 1)

- **Branch / Base:** `feat/v1.3` (`405647b`, Slice 1 committed) on top of `v1.2.0` (`e8ec100`).
- **Verified Tests:** `npm test` passes **32/32** (`v1.2.test.js`, `v1.3.test.js`, `memory.test.js`) with `WALKIE_REGISTRY_DIR` test isolation.
- **Note:** Only `STATE.md`, `DECISIONS.md`, `MAP.md`, `HANDOFF.md` reflect current `feat/v1.3`; older `docs/kt/00-BASE.md`..`02-STATE.md` predate `v1.3`.

## Shipped in Slice 1 (`405647b`)
- **Zero-token wait:** Persistent per-thread `seq`, `GET /local/events`, and `walkie watch --thread <id>` (`next_action`: `wait`, `stop_resolved`, `stop_needs_human`, `peer_offline`; exits `1` on `FAILED` delivery or offline daemon).
- **Bounded events & polling:** `thread-events/<id>.json` capped at 200 events (`store.ts`); `walkie_inbox` emits `polling_budget_hint` after 2 consecutive empty polls per thread and resets on arrival.
- **Same-repo & registry locking:** Daemons keyed by `(repo_root, data_dir)`; `local-peers.json` guarded by `{pid, token}` lockfile with Windows `EPERM`/`EBUSY` retries and `WALKIE_REGISTRY_DIR` override.
- **Routing & delivery visibility:** Cross-list duplicate `peer_name` disambiguation (`name@host`) + HTTP `409` on ambiguous `/local/send`; `queueOutgoing` marks only `CLAIMED` as `ANSWERED` (preserving `UNREAD`); unexpected receiver errors return `500` (retryable); `last_error` surfaced in `outbox_delivery`.
- **Payload & adapters:** `dirty_files` capped at 50 + `... (+N more)`; `init.ts` uses `walkie` on `PATH` with no absolute paths and adds `--agent antigravity`; `hook.ts` strips peer `summary`/`topic`/`agent_id`; MCP defaults `model` via `getClientVersion()`.

## Open Slice 2 Queue (P0 / P1)
- **WT-01 (P0):** Loopback control plane (`server.ts:61-107`) lacks local secret, `Origin`, `Host`, and `Content-Type` checks (or UDS/named-pipe split for `/local/*`).
- **WT-02 (P0):** Inbound `callback_url` rebinds `thread.peer_url` (`store.ts:295-297`); `tokenResolver` attaches own `sessionToken` to unknown URLs (`server.ts:162`); `fetch` follows redirects.
- **WT-03 (P1):** Unfenced peer text in `walkie_status`, `/local/send` 404 errors, and `walkie_live_arm collect`.
- **WT-06 (P1):** Scrubber `\b` misses `DB_PASSWORD=`/`JWT_SECRET=`, URI rule leaks `@` passwords, empty `key=\nnext=val` crosses `\n`, `RULES[1]` `isAlreadyRedacted` is dead code.
- **WT-11 (P1):** Delete or daemon-enforce unused session dials (`disclosure`, `trust`, `autonomy`, `instrumentation`).
- **Stop-hook continuation:** Make Claude `Stop` hook block/wait (`stop_hook_active` guard) and align Copilot hook events.

## Deferred to v1.4
- Single-use join tokens (`WT-24`), exact-payload human approval (`WT-21`/`WT-27`), receive-side turn/thread budgets (`WT-28`), `peer_id`-bound resolve (`WT-29`), `audit.ts` v2 + transcript export (`WT-53`), BYO/E2E relay transport (`WT-50`), `LIVE_ARM` `traceparent` + allowlisted `log_path` (`WT-31`).
