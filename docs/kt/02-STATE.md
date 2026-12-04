# Current State & v1.2 Backlog (Update End of Every Chat)

- **Latest State:** v1.2 P0 and P1 implemented (config loader, fail-closed remote daemon auth, expanded `node:test` security/protocol suite).
- **Working Split:** Gemini Web (architecture, threat review, specs) + local GitHub Copilot Fusion (code edits, `file:line` audits, test execution), synced via `docs/kt/`.

## Verified P0/P1 State
1. **Runtime config:** `src/config.ts:35-108` loads effective `<dataDir>/config.json` and validates known values. CLI/env/config/default precedence is implemented for port and `max_turns`; default dials are loaded for CLI/MCP sends.
2. **Remote auth:** raw `walkie daemon --public-url` refuses missing or whitespace-only `--token` (`src/cli.ts:307-325`, `src/daemon/server.ts:122-124`). Remote `/handshake` and `/message` fail closed (`src/daemon/server.ts:218-221,246-249`).
3. **Automated baseline:** `package.json:30` runs `npm run build && node --test dist/test`; `src/test/v1.2.test.ts:30-365` covers config, public auth rejection, token matching, unknown threads, `max_turns`, SSRF, proxy headers, payload size, scrubber rules, and resolution exemptions.

## Prioritized v1.2 Backlog
1. **P0 — Config Loader & Remote Auth Guard (`modules/config-and-dials.md`, `modules/daemon-and-security.md`) — complete**
   - Runtime config loader and precedence are implemented.
   - Raw remote daemon startup is fail-closed.
   - Dials remain Zod-validated prompt metadata; `memory_mode` remains a loaded P0 setting pending P2 semantics.
2. **P1 — Automated Security & Protocol Tests (`modules/daemon-and-security.md`) — complete**
   - Added node built-in `node:test` coverage for auth, proxy-header rejection, SSRF, 64 KB cap, scrubber patterns, unknown `thread_id` `404`, and `max_turns` exemptions.
3. **P2 — Memory Freshness & Eviction (`modules/memory.md`):**
   - Wire `memory_mode` (`lazy` vs. `off` / `strict`), define stale-SHA invalidation rules, and cap memory payload size injected into `/walkie`.
**Out of core v1.2 backlog:** Web-to-IDE / `walkie clip` and browser-extension integration are personal-tool ideas, not agent-walkie product scope. Keep them in a separate repository or local script; do not add clipboard, DOM, Chrome, or Native Messaging hooks to `agent-walkie`.