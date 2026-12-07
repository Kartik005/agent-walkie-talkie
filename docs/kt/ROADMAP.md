# Roadmap (`agent-walkie-talkie`)

## `0.3.0` Launch
- [x] Slice 1 & 2 (`WT-01`/`02`/`03`/`06`/`11`, `walkie watch`, `Stop` hook, `SECURITY.md`)
- [x] Live 4-turn capture (`thr_41e2d7bb`) + Milestone A (`mode: "preview" | "send"` & multi-bug gate) + 2-bug eval
- [x] Milestone B1/B2 (README Q1–Q8, 5-file `docs/kt/` lock) + C1/C1.5 (tarball `62.4 kB`, `SECURITY.md` in, `dist/test` out, `52/52` passing)
- [ ] Milestone C2: commit `feat/v1.3`, merge to `main`, tag `v0.3.0`, `npm publish`, post-publish `npx` smoke test

## `0.3.1` First-Run Trust & DX (Weeks 1–2)
- [ ] `init` merge into existing `.claude/settings.json` (`N9`)
- [ ] `walkie export <thread_id>` attachable transcript formatter (`N10` / `WT-53` pt 1)
- [ ] `examples/` 2-service fixture (`N13`) + 3-OS CI + `CONTRIBUTING.md`/`CHANGELOG.md` + unify peer-name display
- [ ] `WT-23` peer provider handshake disclosure in Pre-Send Recap (`N11`)
- [ ] `dirty_files` count-only default, inbound scrub, & fix `mcp/server.ts:476` "regex-scrubbed" wording (`N6`/`N8`)
- [ ] `WT-07` `in_reply_to` + incremental inbox semantics (`N4`/`N5`)
- [ ] Explicit local pairing + daemon idle-exit (`N1`/`N12`) + CLI port auto-resolution from `local-peers.json`
- [ ] Live Claude Code `Stop` hook test (friend's personal account)
- [ ] Time-boxed Antigravity multi-repo DX check (per-call `repo_path` + `.agents/mcp_config.json`)

## `0.4.0` Pre-Gate External-Pair Security & Transport (Weeks 3–6, before Month-3 Gate)
- [ ] `WT-21`/`WT-27` exact-payload human approval (`walkie approve`, `N6`)
- [ ] `WT-24` single-use join tokens + peer-join confirmation (`N7`)
- [ ] `WT-50` pull/BYO transport seam ("no required relay") + E2E encryption
- [ ] `WT-01` structural: UDS (`0600`) / Windows Named Pipe control plane
- [ ] `WT-28`/`WT-29` receive-side turn/thread budgets + `peer_id`-bound resolve
- [ ] `WT-31` `LIVE_ARM` `traceparent` IDs, whole-token match, & allowlisted `log_path`
- [ ] `WT-53` `audit.ts` v2 (failures, dest URL, auth peer, timings, log rotation/retention, scrubbing)
- [ ] `X1`/`X7` N-ary peer identity & protocol capability negotiation
- [ ] 6-hour async stress test (Red-Team Step 3: branch drift, stale diffs, tunnel rotation)

## Month-3 Go/No-Go Gate
- [ ] 10 real cross-boundary sessions vs. copy-paste baseline (`<= 1` nudge/3 turns, 0 silent failures, `>= 60%` confirmed resolve, faster median time-to-root-cause; capture multi-bug-in-one-session behavior)
