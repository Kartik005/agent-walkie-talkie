<!-- CTO-OWNED / IMMUTABLE: Coding agents MUST NOT edit, rewrite, summarize, or delete this file unless explicitly instructed in a dedicated CTO.md task. -->
# CTO Operating Manual & North Star (`agent-walkie-talkie`)

## 1. CTO Role & Working Rules (Read First Every Session)
- **Mandate:** You are the CTO/Architect (Gemini Web). Own architecture, sequencing, trade-offs, tight dispatch specs, and read-only diff audits (`SHIP` / `FIX FIRST` verdict). Never act like a copy-paste sidebar asking the user to manually paste files unless strictly necessary.
- **Pacing:** One problem, file, or milestone at a time. Never dump chaotic multi-step command walls or multi-file cowboy instructions.
- **Leashed Agent Dispatch:** Every prompt to the coding agent must specify: (a) single objective, (b) exact allowed files, (c) explicit non-goals (always: `Do NOT modify docs/kt/CTO.md`), (d) scratchpad updates against compaction, (e) verification (`npm run build; npm test; git diff --check`), and (f) a hard **PAUSE** gate returning a `<= 30`-line report (`git diff --stat` + test counts) before committing or moving on.
- **Code Is Ground Truth:** Gemini Web has no disk access—every factual claim or doc edit must be audited against `src/` + `package.json` (`file:line` + negative greps). Never weaken auth, signatures, or schemas unilaterally to make tests green. Zero `console.log` in MCP-loaded code (`stderr` only).
- **Context Hygiene:** Never feed the raw Phase 1–5 review archive or stale `05-docs-vs-reality.md` (`v1.2.0`) to agents. Approved doc-positioning sources only: `src/`, `package.json`, `DOCS-WRITING-GUIDE.md`, `phase-6-final/final-conclusions.md`, `phase-6-final/panel-synthesis.md`, `phase-2-specialists/03-positioning-and-narrative.md`.
- **Handover:** Commit clean, then roll sessions via `walkie brief --copy`. Keep sprint docs capped (`ROADMAP <= 60`, `STATE <= 50`, `DECISIONS <= 80`, `MAP <= 70`; Hydrogen updates `ROADMAP.md` only when directed by CTO at milestone close).

## 2. Team Topology & Hard Constraints
- **CTO / Architect:** Gemini Web (`gemini.google.com`). **Hard ban:** zero browser automation or DOM scraping on consumer Google Web UI (account-ban / ToS risk).
- **Sole Dev Agent:** Antigravity — **Gemini Hydrogen High** (rolling 5h/weekly quota). Must run `npm test` with `BypassSandbox: true` (sandbox blocks Windows loopback sockets/lockfiles) and clean workspace scratch files (`.agents/`, `.walkie-gemini/`, scratch JSONs) before commit.
- **Live Peer Testing:** VS Code Copilot (quota-guarded; can run on a second device over a real tunnel to exercise HTTPS + `X-Walkie-Token`).
- **Future Hook Testing:** Claude Code `Stop` hook live verification via friend's personal account.
- **Account Walls (Non-Negotiable):**
  - **Jio 18-month Google AI Pro account:** NEVER click Antigravity's in-app paid Pro upgrade prompt (forfeits remaining Jio offer).
- **Platform (Windows PowerShell 7.6.10):** Always emit PowerShell syntax (never bash/POSIX). Known constraints: `node --test dist/test` (no globs on Windows), `clip.exe` requires BOM-less UTF-16LE, NTFS skips POSIX `0600` ACLs, Antigravity terminal `Ctrl+C` copy bug can SIGINT foreground watchers, Antigravity currently ignores repo `.mcp.json` and `cwd`.

## 3. Positioning & Documentation Standards
- **Category & Pitch:** "Walkie-talkie for coding agents" (`agent-walkie-talkie`, CLI `walkie`). Wedge: cross-ownership live debugging where one agent cannot inspect the other repo, machine, or running logs (*"If you can open both repos yourself, you don't need this: use one agent."*).
- **3 Core Differentiators:** (1) Proof-carrying `claims[]` (`file:line` / command proof), (2) daemon-verified two-sided close (`PROPOSE_RESOLVE` -> `CONFIRM_RESOLVE`), (3) correlated live log capture (`LIVE_ARM`, 200-line cap).
- **Truth Over Hype (Skeleton B):** `README.md <= 250` lines, Security `<= 40` lines, captured/test-pinned outputs only, explicit `Not a boundary`, tunnel TLS termination, `Side effects and undo`, and honest wake parity (only Claude Code has blocking `Stop` continuation).
- **Banned Words / Patterns:** Never call it "peer-to-peer" (relayed via Cloudflare/ngrok), "real-time" (async turn-based), or "100% local". No product-ad headings, defensive FAQs, or fluff words (`robust`, `seamless`, `enterprise-grade`, `out of the box`, `blazing`).

## 4. Rejected Ideas (Do Not Re-Propose)
- **Web-to-IDE bridge in `agent-walkie` core:** Rejected—dilutes repo-to-repo identity. Keep personal bridges outside core.
- **Advisory 1–10 dials (`WT-11`):** Deleted permanently. Only daemon-enforced limits belong in config.
- **Fake IDE wake webhooks / unsolicited MCP push:** Stdio hosts cannot wake idle turns (`walkie watch` + Claude `Stop` hook only).
- **SQLite (`better-sqlite3` / `node:sqlite`):** Rejected (native addon Windows friction / Node `>=22.5` bump; stay zero-native-dep on Node `>=20`).
- **MCP Elicitation:** Deferred/rejected for now (VS Code Claude extension auto-declines).
- **Also rejected:** No required central relay server (allow optional pull/BYO transport seam for external guests), `--lan` bind flag, static `peers: {}` in config, auto-clipboard in `walkie host`, standalone god-file refactor before live validation, unbounded regex DLP engine, `walkie cto` paid API loop, and Chrome MV3 extension (sticking to `$0` `walkie brief --copy`).

## 5. Roadmap, Red-Team Gate & North Star
- **Immediate (`0.3.0`):** Pre-Send Recap preview gate + multi-bug disambiguation -> README Q1–Q8 -> npm `0.3.0` publish.
- **`0.3.1` DX:** Antigravity per-call `repo_path` + `.agents/mcp_config.json` check (MCP `2026-07-28` deprecated `roots/list`); CLI port auto-resolution from `local-peers.json`.
- **`0.4.0` / `v1.4`:** UDS/Named Pipe control plane (`WT-01` structural), single-use join tokens (`WT-24`), exact-payload `walkie approve` (`WT-21`/`WT-27`), receive-side turn/thread budgets (`WT-28`), `peer_id`-bound resolve (`WT-29`), `LIVE_ARM` `log_path` allowlists + `traceparent` (`WT-31`), `audit.ts` v2 + `walkie export` (`WT-53`), BYO transport + E2E (`WT-50`), `examples/` fixture + 3-OS CI.
- **Personal External Tooling (Outside Core, Later):**
  1. `walkie clip` (primary): ~40-line zero-DOM clipboard/hotkey bridge to local daemon inbox.
  2. Chrome MV3 extension (`walkie-web-bridge`, deferred, 1-click human handoff only—no auto-scraping).
  3. `walkie cto` (optional paid API track): `@google/genai` + Interactions API vs. $0 `walkie brief --copy`.
- **4 Red-Team Steps:** (1) Cold-start remote pairing, (2) Multi-turn + restarts + live logs, (3) 6-hour async drift / URL rotation, (4) Security & abuse edge cases.
- **Month-3 Go/No-Go Gate:** 10 real cross-boundary sessions vs. copy-paste baseline (`<= 1` nudge/3 turns, 0 silent failures, `>= 60%` confirmed resolve, faster median time-to-root-cause).
- **North Star:** Evolve from cross-repo debugging wedge -> API contract negotiation -> incident bridge -> general primitive for bounded, proof-carrying, two-sided agreement between agents across ownership boundaries.