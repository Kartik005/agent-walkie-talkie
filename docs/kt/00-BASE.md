# agent-walkie — Base Context (Always Load)

## Product Positioning
- **What it is:** Local HTTP daemon (`127.0.0.1`) + thin stdio MCP server (`walkie mcp`) connecting two coding agents (Claude Code or GitHub Copilot) across two developers' machines or two local repos/git worktrees over `walkie/1.0`.
- **Target user:** Practical backend/fullstack engineers debugging multi-repo or microservice issues—**not** unattended autonomous "vibe coding." Agents gather `file:line` evidence, correlated logs, and contract diffs; humans approve turn 1, local file edits, and final fixes.
- **No central relay:** Remote pairs use ephemeral `cloudflared` (fallback `ngrok` or `--public-url`) tunnels; local pairs auto-discover over loopback via `~/.walkie/local-peers.json`.

## Stack & Runtime
- **Language / Runtime:** TypeScript on Node.js `>=20.0.0`, compiled to `dist/`, CLI binary `walkie` (`dist/cli.js`), MIT license.
- **OS status:** Manually verified on Windows PowerShell; no automated CI matrix or test runner in `package.json` yet.

## Source Map
| File | Responsibility |
|---|---|
| `src/cli.ts` | CLI entry (`init`, `host`, `join`, `daemon`, `send`, `status`, `peers`, `mcp`, `hook`) |
| `src/daemon/server.ts` | Loopback HTTP daemon, `/local/*`, `/message`, `/handshake`, auth, SSRF guard, 64 KB cap |
| `src/daemon/tunnel.ts` | Spawns `cloudflared` (fallback `ngrok`) and parses public tunnel URL |
| `src/daemon/registry.ts` | Manages `~/.walkie/local-peers.json` (`0600` on POSIX, default ACL on Windows) |
| `src/daemon/store.ts` | Disk outbox, inbox, threads, leases/retries, and `.walkie/` local memory |
| `src/protocol/schema.ts` | `walkie/1.0` envelope schema, intents, `DEFAULT_MAX_TURNS = 16`, dial validation (`1–10`) |
| `src/protocol/scrubber.ts` | Regex redaction (PEM, Bearer/Basic, DB URI passwords, API key prefixes, key/value secrets) |
| `src/mcp/server.ts` | 6 MCP tools, `/walkie` prompt, daemon resolution, auto-spawn, `<untrusted_peer_message>` fencing |
| `src/adapters/init.ts` | Scaffolds `.walkie/config.json`, `.mcp.json`, `.gitignore`, hooks, and `SKILL.md` |
| `src/adapters/SKILL.md` | Agent protocol instructions (Pre-Send Recap, dials guidance, proof-first turns, Resolution Summary) |

## Hard Invariants (Never Violate)
1. **Terminal owns credentials and URLs:** Tunnel URLs and `wlk_*` tokens stay in ephemeral daemon memory; LLM chat only sees logical service names (e.g., `billing-service`).
2. **Strict message bus:** Remote peers can only send structured turns (`QUESTION`, `EVIDENCE`, etc.). No MCP tool executes arbitrary shell commands or edits remote repos.
3. **Explicit human gates:** `/walkie` shows a 3-bullet Pre-Send Recap (`Peer`, `Context`, `First Ask`) before turn 1 and closes with a 4-part Resolution Summary (`Root Cause`, `Changes Made`, `Verification`, `Follow-Ups`).
4. **Honest boundaries:** Never claim "100% local" (model providers see context; tunnel providers terminate TLS) and never treat regex scrubbing, `<untrusted_peer_message>` tags, or prompt dials as security/authorization boundaries.
5. **Code beats docs:** Every factual claim in `README.md` or `docs/kt/modules/` must match `src/`.