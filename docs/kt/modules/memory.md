# Memory

## Owning Files (paste these alongside this KT file)
- `src/daemon/memory.ts:10-100`
- `src/daemon/git.ts:3-50`
- `src/daemon/server.ts:545-575`
- `src/mcp/server.ts:590-615`
- `src/adapters/init.ts:62-85`

## Current Behavior (Code-Verified)
- `walkie_session_start` invokes server freshness checks and sends `INTRO` metadata. [`src/mcp/server.ts:277-347`]
- Freshness reads `.walkie/service-card.md` and `.walkie/lessons.md`; it extracts `last_synced_sha` only from the service card. [`src/daemon/memory.ts:10-48`]
- Git snapshot returns short SHA, branch, dirty files, and `is_git_repo`; missing Git returns `no-git`/`unknown`. [`src/daemon/git.ts:3-33`]
- Freshness forces refresh when no service card exists, a SHA is unreachable, or current diff/dirty files are non-empty. [`src/daemon/memory.ts:24-48`]
- `/local/freshness` accepts `repo_path` and delegates to `checkFreshness`; `/local/memory` validates `service-card` or `lessons` and non-empty content. [`src/daemon/server.ts:545-575`]
- `walkie_memory_update` writes a service card or appends lessons. [`src/mcp/server.ts:590-615`]
- A service card is overwritten at `.walkie/service-card.md` with current SHA, branch, timestamp, and related files. [`src/daemon/memory.ts:57-75`]
- Lessons append to `.walkie/lessons.md`, stamped with date, short SHA, branch, and related files. [`src/daemon/memory.ts:77-100`]
- `.walkie/config.json`, inbox, outbox, threads, audit/log, live captures, and memory share the repo `.walkie/` data tree.
- `memory_mode: "lazy"` is init-only; no source reads or enforces it. [`src/adapters/init.ts:62-76`]

## Contracts & Invariants (Do Not Break)
- Memory writes require local verification; peer text alone is not sufficient.
- Service-card writes are snapshots; lessons are append-only.
- Freshness must distinguish dirty files, reachable changes, unreachable SHAs, and non-Git repos.
- Git SHA and branch metadata must match the inspected repository.

## Known Gaps / v1.2 Hooks
- Wire `memory_mode` as `lazy`, `off`, or `strict`; currently it is inert.
- Define stale-SHA invalidation beyond “no service card,” unreachable SHA, or dirty/diff changes.
- Bound memory payload size and prompt-injection handling before injecting memory into `/walkie`.
- Add eviction or compaction for `.walkie/lessons.md` and stale service cards.
