# Config and Dials

## Owning Files (paste these alongside this KT file)
- `src/adapters/init.ts:62-185`
- `src/config.ts:35-108`
- `src/cli.ts:146-160, 307-325, 385-405`
- `src/mcp/server.ts:16-24, 94-155, 336-369`
- `src/protocol/schema.ts:23-30, 77-94`
- `src/adapters/SKILL.md:38-45`

## Current Behavior (Code-Verified)
- `walkie init` creates `.walkie/config.json` only if absent and writes `port`, `developer`, `service`, `memory_mode: "lazy"`, `max_turns: 16`, and `default_dials` (`4,4,4,3`). [`src/adapters/init.ts:62-85`]
- Existing `.walkie/config.json` is preserved without merge or validation. [`src/adapters/init.ts:65-85`]
- `src/config.ts:35-108` loads config from effective `<dataDir>/config.json`, where dataDir is resolved relative to `repoRoot`. Malformed JSON or invalid known values fail on stderr; unknown keys warn on stderr.
- Config precedence is: port/max_turns CLI flag > `WALKIE_PORT`/`WALKIE_MAX_TURNS` > file > code default. Daemon startup and auto-spawn may increment from the resolved base port; client lookup prefers an explicit port, then live registry/MCP URL resolution, then config port.
- MCP env defaults are `WALKIE_REPO_PATH`, `WALKIE_DEV`, `WALKIE_SERVICE`, `WALKIE_MODEL`, and `WALKIE_EFFORT`; daemon URL is `WALKIE_DAEMON_URL`. [`src/mcp/server.ts:15-18`]
- MCP daemon resolution first uses explicit `WALKIE_PORT` or loopback/non-loopback `WALKIE_DAEMON_URL`, then the exact-repo registered daemon, then a free port from the config/code base. [`src/mcp/server.ts:94-155`]
- CLI utilities use explicit `--port` or `WALKIE_PORT`, then a live daemon for `repoRoot`, then config `port` or `6789`. [`src/cli.ts:146-160`]
- `--max-turns` is followed by `WALKIE_MAX_TURNS`, config `max_turns`, and `16`; MCP uses the same env/file/default chain. [`src/cli.ts:385-405`, `src/mcp/server.ts:336-369`]
- Dials are Zod integers in 1–10 and envelope metadata. [`src/protocol/schema.ts:23-27,77-94`]
- No TypeScript branch checks dial values. The SKILL text constrains local agent behavior only. [`src/adapters/SKILL.md:38-45`]

## Contracts & Invariants (Do Not Break)
- Config warnings and errors use stderr only; MCP stdout remains JSON-RPC-clean.
- Preserve explicit CLI/env precedence above file defaults.
- Unknown config keys warn and do not fail startup.
- `memory_mode` accepts `lazy`, `off`, or `strict`, but P2 owns its runtime freshness/eviction semantics.
- Keep peer-provided dial values incapable of modifying another agent's privileges.

## Known Gaps / v1.2 Hooks
- Add a config loader with file reads and an explicit `CLI > env > config > code default` chain.
- Implement `memory_mode` semantics instead of writing the inert `"lazy"` default.
- Decide whether dial values remain prompt-only or gain code-enforced disclosure/autonomy bounds.
- Validate existing config files and preserve unknown fields if merging is later added.
