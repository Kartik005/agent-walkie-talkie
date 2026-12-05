# Current State & v1.2 Backlog (Update End of Every Chat)

- **Latest State:** v1.2 P0, P1, and P2 implemented (runtime config and fail-closed remote auth; security/protocol tests; local memory freshness, modes, limits, and prompt injection).
- **Working Split:** Gemini Web (architecture, threat review, specs) + local GitHub Copilot Fusion (code edits, `file:line` audits, test execution), synced via `docs/kt/`.

## Verified v1.2 State
1. **Runtime config:** `src/config.ts` loads effective `<dataDir>/config.json` and validates known values. CLI/env/config/default precedence is implemented for port and `max_turns`; `WALKIE_MEMORY_MODE` overrides the memory mode in config. Default dials are loaded for CLI/MCP sends.
2. **Remote auth:** raw `walkie daemon --public-url` refuses missing or whitespace-only `--token` (`src/cli.ts:307-325`, `src/daemon/server.ts:122-124`). Remote `/handshake` and `/message` fail closed (`src/daemon/server.ts:218-221,246-249`).
3. **Automated baseline:** `npm test` builds and runs both `src/test/v1.2.test.ts` and `src/test/memory.test.ts`.
4. **Repository memory:** `memory_mode` (`lazy`, `off`, `strict`) is enforced. Git freshness is anchored to full SHAs; the Walkie data directory is excluded from dirty checks; stale memory, non-Git TTL, write limits, lesson eviction, secret scrubbing, and bounded `/walkie` injection are covered by tests.

## Prioritized v1.2 Backlog
1. **P0 — Config Loader & Remote Auth Guard (`modules/config-and-dials.md`, `modules/daemon-and-security.md`) — complete**
   - Runtime config loader and precedence are implemented.
   - Raw remote daemon startup is fail-closed.
   - Dials remain Zod-validated prompt metadata.
2. **P1 — Automated Security & Protocol Tests (`modules/daemon-and-security.md`) — complete**
   - Added node built-in `node:test` coverage for auth, proxy-header rejection, SSRF, 64 KB cap, scrubber patterns, unknown `thread_id` `404`, and `max_turns` exemptions.
3. **P2 — Memory Freshness & Eviction (`modules/memory.md`) — complete:**
   - Enforce the three memory modes, freshness rules, write/prompt caps, lesson eviction, and safe local injection.
**Out of core v1.2 backlog:** Web-to-IDE / `walkie clip` and browser-extension integration are personal-tool ideas, not agent-walkie product scope. Keep them in a separate repository or local script; do not add clipboard, DOM, Chrome, or Native Messaging hooks to `agent-walkie`.