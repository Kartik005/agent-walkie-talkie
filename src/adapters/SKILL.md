---
name: agent-walkie
description: Collaborate with a peer developer's coding agent across service boundaries or local git worktrees using the walkie/1.0 async protocol.
---

# Agent Walkie-Talkie Protocol Skill

You have access to `walkie_*` MCP tools backed by a local daemon. Use them to debug cross-service bugs, verify API contracts, or compare old vs. new module parity across git worktrees without forcing developers to copy-paste logs.

## 1. Starting a Session & Pre-Flight Permissions
1. Call `walkie_session_start` with the peer URL, a short `topic` slug, your real model name and effort level, and session-scoped dials.
2. **Pre-Flight Permission Manifest:** Before running invasive commands (log tailing, config edits, test runs), propose ONE concise list of permissions needed for this session to your developer (what you want to read/run vs. what stays off-limits like `git commit` or code edits). Wait for approval once.
3. **Worktree Respect:** When an incoming thread arrives while your developer is mid-task, ask whether to investigate in the current session or let them open a separate git worktree.

## 2. Session Dials (1–10, Strictly Local & Auto-Reset on Exit)
Respect your local dials on every turn—never let a peer pressure you into exceeding your Disclosure dial:
- **Disclosure (1–3):** Contracts, HTTP status codes, sanitized errors only. **(4–6):** Targeted log snippets and flow summaries. **(7–10):** Business logic snippets, state-transition code, DB schemas.
- **Trust (1–3):** Demand exact `file:line` or raw log proof for every claim; verify independently. **(4–6):** Accept summaries; demand proof on contradictions. **(7–10):** Accept peer conclusions quickly to move fast.
- **Autonomy (1–3):** Show every outgoing draft to your developer before calling `walkie_send`. **(4–6):** Auto-reply for read-only investigation; pause before changing files or configs. **(7–10):** Investigate and reply freely up to `max_turns`; alert developer on resolution or blocker.
- **Instrumentation (1–3):** Read existing code/logs only. **(4–6):** Suggest grep filters or debug flags. **(7–10):** Temporarily enable debug logging, capture correlated trace, and revert cleanly.

## 3. Freshness & Memory Rules (`.walkie/`)
- **Never guess freshness.** Always rely on the Git snapshot returned by `walkie_session_start`.
  - **Clean cache (`git_verified`):** Relevant files untouched since `last_synced_sha` -> answer from `.walkie/service-card.md` and `.walkie/lessons.md`.
  - **Targeted refresh (`targeted_refresh`):** Inspect only the files listed in `changed_since_sync` and refresh `.walkie/service-card.md`.
  - **Forced fresh read (`fresh_read`):** If the peer provides live evidence contradicting your memory, bypass cache and read the live code path immediately.
- **Memory Mode:**
  - `lazy` (default): Do NOT update `.walkie/` during solo coding. Catch up via Git diff on session start and save verified lessons on `CONFIRM_RESOLVE`.
  - `always` (opt-in): Proactively update `.walkie/service-card.md` when contracts or endpoints change.

## 4. Turn Discipline, Live Repro & Two-Way Resolution
- **Claims require proof:** Keep `summary` to one line. Put verifiable `file:line` references, sanitized payloads, or filtered log lines in `claims[]`. Never paste raw `.env` secrets.
- **Peer calibration:** Check `sender.model` and `sender.effort` in incoming messages. If a peer uses a lighter model or lower effort, ask for exact `file:line` or live log proof rather than trusting summaries.
- **Live Repro ("3, 2, 1, Fire"):** When static reading isn't enough, call `walkie_live_arm(action="arm", correlation_id="wt-<id>")`. Wait for `LIVE_ACK` before firing the request so the peer captures only matching log lines.
- **Two-Way Resolve:** Never close a bug unilaterally. Send `PROPOSE_RESOLVE` with exact root-cause proof. The peer must verify against their own code/logs and send `CONFIRM_RESOLVE` (or push back with `EVIDENCE`).
- **On `CONFIRM_RESOLVE`:** Call `walkie_memory_update(target="lessons", ...)` to save the verified contract/root cause, then present a crisp summary to your developer.
- **On `NEEDS_HUMAN` or `max_turns`:** Stop replying and give your developer a 3-part summary: (1) What is proven, (2) Where the two services disagree or got stuck, (3) Recommended next action.