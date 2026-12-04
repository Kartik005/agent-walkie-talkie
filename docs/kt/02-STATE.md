# Current State & v1.2 Backlog (Update End of Every Chat)

- **Latest Tag:** `v1.1.0` (MIT `LICENSE` added; code-verified `README.md` shipped; local + Cloudflare Quick Tunnel smoke tests passed manually on Windows PowerShell).
- **Working Split:** Gemini Web (architecture, threat review, specs) + local GitHub Copilot Fusion (code edits, `file:line` audits, test execution), synced via `docs/kt/`.

## Known v1.1.0 Code Gaps (Verified by Audit)
1. **`.walkie/config.json` is inert:** `walkie init` writes `port`, `max_turns`, `memory_mode: "lazy"`, and `default_dials`, but runtime TypeScript never reads it (`src/adapters/init.ts:62-85`).
2. **Conditional remote auth on raw `walkie daemon`:** `/handshake` and `/message` enforce `X-Walkie-Token` only when a token is set (`src/daemon/server.ts:209-213, 237-243`). Safe in `host`/`join`, footgun if `--public-url` is passed to `walkie daemon` without `--token`.
3. **No automated test suite:** `package.json` has no `test` script; security invariants (SSRF, token auth, 404 thread check, 64 KB cap, scrubber) are only manually verified.

## Prioritized v1.2 Backlog
1. **P0 — Config Loader & Remote Auth Guard (`modules/config-and-dials.md`, `modules/daemon-and-security.md`):**
   - Load `.walkie/config.json` at runtime with explicit precedence (`CLI flag > env var > .walkie/config.json > code default`).
   - Fail closed if `walkie daemon --public-url` is invoked without `--token` (or auto-generate `wlk_*`).
   - Decide which dials stay prompt-policy vs. gain daemon-side enforcement (e.g., `disclosure` / `max_turns` caps).
2. **P1 — Automated Security & Protocol Tests (`modules/daemon-and-security.md`):**
   - Add Node built-in `node:test` suite pinning auth `401/403`, loopback proxy-header rejection, SSRF block, 64 KB cap, scrubber patterns, unknown `thread_id` `404`, and `max_turns` exemptions.
3. **P2 — Memory Freshness & Eviction (`modules/memory.md`):**
   - Wire `memory_mode` (`lazy` vs. `off` / `strict`), define stale-SHA invalidation rules, and cap memory payload size injected into `/walkie`.
**Out of core v1.2 backlog:** Web-to-IDE / `walkie clip` and browser-extension integration are personal-tool ideas, not agent-walkie product scope. Keep them in a separate repository or local script; do not add clipboard, DOM, Chrome, or Native Messaging hooks to `agent-walkie`.