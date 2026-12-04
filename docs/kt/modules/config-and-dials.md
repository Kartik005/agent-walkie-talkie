# Config and Dials

## Owning Files (paste these alongside this KT file)
- `src/adapters/init.ts:62-185`
- `src/cli.ts:152-162, 356-380`
- `src/mcp/server.ts:15-18, 96-134, 307-347`
- `src/protocol/schema.ts:23-30, 77-94`
- `src/adapters/SKILL.md:38-45`

## Current Behavior (Code-Verified)
- `walkie init` creates `.walkie/config.json` only if absent and writes `port`, `developer`, `service`, `memory_mode: "lazy"`, `max_turns: 16`, and `default_dials` (`4,4,4,3`). [`src/adapters/init.ts:62-85`]
- Existing `.walkie/config.json` is preserved without merge or validation. [`src/adapters/init.ts:65-85`]
- `.walkie/config.json` is not read anywhere in `src/`; no runtime code consumes `port`, `memory_mode`, `max_turns`, or `default_dials` from it. [`src/adapters/init.ts:62-85`]
- MCP env defaults are `WALKIE_REPO_PATH`, `WALKIE_DEV`, `WALKIE_SERVICE`, `WALKIE_MODEL`, and `WALKIE_EFFORT`; daemon URL is `WALKIE_DAEMON_URL`. [`src/mcp/server.ts:15-18`]
- MCP daemon resolution is: registered daemon for exact repo; non-loopback `WALKIE_DAEMON_URL` as-is; explicit loopback URL with repo-safety check; else free port from 6789. [`src/mcp/server.ts:96-134`]
- CLI utilities use explicit `--port` first, then the live daemon for `repoRoot`, then 6789. [`src/cli.ts:152-156`]
- `--port` and `--max-turns` are direct CLI inputs; absent `--max-turns` uses `DEFAULT_MAX_TURNS`. [`src/cli.ts:356-380`]
- Dials are Zod integers in 1–10 and envelope metadata. [`src/protocol/schema.ts:23-27,77-94`]
- No TypeScript branch checks dial values. The SKILL text constrains local agent behavior only. [`src/adapters/SKILL.md:38-45`]

## Contracts & Invariants (Do Not Break)
- Do not represent config values as runtime-enforced until a config loader is implemented.
- Preserve direct CLI/MCP precedence unless precedence is intentionally expanded in v1.2.
- If config enforcement is added, keep explicit CLI and env values above file defaults.
- Keep peer-provided dial values incapable of modifying another agent's privileges.

## Known Gaps / v1.2 Hooks
- Add a config loader with file reads and an explicit `CLI > env > config > code default` chain.
- Implement `memory_mode` semantics instead of writing the inert `"lazy"` default.
- Decide whether dial values remain prompt-only or gain code-enforced disclosure/autonomy bounds.
- Validate existing config files and preserve unknown fields if merging is later added.
