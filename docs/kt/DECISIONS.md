# Architecture & Product Decisions (`feat/v1.3`)

## ADR-01: `seq` + `/local/events` + `walkie watch` over Fake IDE Wake Webhooks
- **Chose:** Persistent monotonic `seq` per thread, `GET /local/events` long-poll with `next_action`, `walkie watch`, and a 2-empty-poll `polling_budget_hint`.
- **Rejected:** Fake IDE wake webhooks or pushing autonomous MCP notifications expecting idle hosts to spawn turns.
- **Why:** Stdio MCP hosts (Claude Code, Copilot, Antigravity) cannot wake an idle LLM turn from an unsolicited server event, and model-side 25s poll loops waste tokens. Waiting in `walkie watch` burns zero tokens while active and exits cleanly on arrival, terminal states, failure, or peer offline.

## ADR-02: Locked JSON/JSONL Store on Node `>=20` over SQLite
- **Chose:** File-per-record JSON/JSONL (`inbox/`, `outbox/`, `threads/`, `thread-events/`, `logs/`) plus `{pid, token}` file locking with Windows `EPERM`/`EBUSY` retries (`registry.ts`).
- **Rejected:** `better-sqlite3` (native C++ addon build friction across Node/OS targets) and `node:sqlite` (requires bumping `engines.node` from `>=20.0.0` to `>=22.5+`).
- **Why:** Keeps `walkie` zero-native-dependency on Node 20+ with two runtime npm packages (`@modelcontextprotocol/sdk`, `zod`) while bounding event growth to 200 entries per thread.

## ADR-03: Defer MCP Elicitation for Turn-1 Approval
- **Chose:** Keep the prompt-level Turn-1 `Peer / Context / First Ask` y/n gate (`SKILL.md` / `/walkie`) for now; target CLI/daemon approval (`WT-21`) in Slice 2/v1.4.
- **Rejected:** Wiring MCP `elicitation` as the primary Turn-1 approval gate today.
- **Why:** Client support is uneven—notably the VS Code Claude Code extension auto-declines MCP elicitation requests—so relying on it would silently break Turn-1 sends for target users.

## ADR-04: Safe CTO Loop via `docs/kt/` + `walkie brief` (or Official API Later)
- **Chose:** Capped `docs/kt/{STATE,DECISIONS,MAP,HANDOFF}.md` files bundled on demand by `walkie brief` (`--copy`, `--thread`, `--no-git`), with official API integration deferred.
- **Rejected:** Consumer web-UI browser automation or scraping chat tabs to relay CTO context.
- **Why:** Browser automation violates platform/anti-bot boundaries and breaks on auth/CAPTCHAs; a deterministic Markdown brief is zero-dependency, auditable, and works with any model or CLI.

## ADR-05: Freeze `.walkie/` Memory Subsystem Until Core Loop Is Proven
- **Chose:** Keep `src/daemon/memory.ts` (684 lines) unchanged until 1:1 cross-boundary debugging sessions prove reliable end-to-end.
- **Rejected:** Expanding `service-card` / `lessons` features or cross-peer memory sync now.
- **Why:** Memory already has heavy complexity relative to the core loop; engineering bandwidth must first close `WT-01`/`WT-02`/`WT-03`/`WT-06` and Stop-hook continuation.
