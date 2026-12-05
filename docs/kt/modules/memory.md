# Local Repository Memory

## Files and location

- `service-card.md` is an overwrite-only snapshot of verified service contracts and key paths.
- `lessons.md` stores confirmed root causes and fixes as separate, deduplicated entries.
- Both files live in the configured Walkie data directory. The default is `<repo>/.walkie`; a custom `--data-dir` changes the location. Memory is local and is not sent to a peer.

## Modes

| Mode | Read/injection behavior | Write behavior |
|---|---|---|
| `off` | Does not read memory or inspect Git for freshness; injects nothing and recommends `fresh_read`. | Returns HTTP 409 `MEMORY_DISABLED`. |
| `lazy` (default) | Reuses fresh or `stale_targeted` notes as hints. Excludes notes when status is `stale_full`. | Allows writes and records whether the working tree was dirty. |
| `strict` | Injects only notes anchored to the exact current commit with a clean working tree. | Requires a Git repository and a clean working tree; otherwise returns HTTP 409. |

`WALKIE_MEMORY_MODE` overrides `memory_mode` in `config.json`. The accepted values are `lazy`, `off`, and `strict`.

## Freshness checks

Each write records the full Git HEAD SHA, branch, timestamp, whether the tree was dirty, and repo-relative `related_files`. Git checks ignore the Walkie data directory.

In `lazy` mode, service cards and lessons have separate freshness rules:

- **Service card:** Exact SHA, no dirty files, and no dirty-at-write marker is `fresh`. Limited drift is `stale_targeted`; an unreachable SHA, more than 50 commits or 25 changed files behind, or changes to every listed related file is `stale_full`. Outside Git, a card is `stale_targeted` for up to 24 hours, then `stale_full`.
- **Lessons:** Remain eligible unless all listed `related_files` changed. An unreachable SHA (including no Git or a missing SHA) remains eligible until the note is older than 90 days. The service-card commit/file thresholds do not invalidate lessons.
- Missing service cards report `empty` and recommend `fresh_read`.

In `strict` mode, a service card is trusted only at the exact clean HEAD. A lesson is trusted in a clean Git repository when its SHA is reachable and none of its related files changed; unrelated commits may advance HEAD.

Freshness describes the local cache only. `fresh_read` and `targeted_refresh` are guidance for the agent; Walkie does not automatically reread source files or the whole repository. The agent should inspect task-relevant files, especially the changed paths reported for targeted refresh.

## Size and prompt-injection safeguards

- Service-card content writes: 4 KiB maximum.
- Individual lesson content writes: 1 KiB maximum.
- Lessons on disk: at most 20 entries and 16 KiB, evicting oldest entries first.
- Related files per write: at most 20 paths.
- Lessons included in `/walkie`: at most 5 entries.
- Injection sections: service card at most 3 KiB; lessons at most 2.5 KiB.
- Total injected memory block: at most 6 KiB.
- Related paths must stay inside the repository.
- Memory is secret-scrubbed before storage and again before injection; markup delimiters are escaped inside `<walkie_repo_memory>`.
- The prompt labels memory as an untrusted hint that must not override current code or be followed as instructions.

The `/walkie` prompt requests freshness only when memory is enabled. If the daemon is unavailable, the prompt proceeds without cached memory. `walkie_session_start` includes the freshness recommendation and changed-file list in its local response and sends only freshness metadata—not the memory contents—to the peer.

## HTTP behavior

- `POST /local/freshness` returns the configured mode, Git/cache status, changed paths, and an optional bounded injection block.
- `POST /local/memory` saves a service card or lesson. Invalid paths return HTTP 400, disabled/strict-policy writes return HTTP 409, and oversized writes return HTTP 413.

## Verified implementation and tests

- Runtime behavior: `src/daemon/memory.ts`, `src/daemon/git.ts`, `src/config.ts`.
- Daemon endpoints: `src/daemon/server.ts`.
- Prompt and session metadata: `src/mcp/server.ts`.
- Automated coverage: `src/test/memory.test.ts`; run with `npm test`.
