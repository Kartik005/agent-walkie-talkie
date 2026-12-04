# MCP and UX

## Owning Files (paste these alongside this KT file)
- `src/mcp/server.ts:222-242,254-319,372-486,491-615,617-675`
- `src/adapters/hook.ts:39-90`
- `src/adapters/init.ts:88-160`
- `src/adapters/SKILL.md:7-45`

## Current Behavior (Code-Verified)
- The MCP server exposes exactly six tools: status, session start, send, inbox, live arm, and memory update. [`src/mcp/server.ts:254-319,372-615`]
- It also registers one `/walkie` prompt. [`src/mcp/server.ts:617-675`]
- `walkie_status` reports daemon, peer names, pending counts, and threads. [`src/mcp/server.ts:254-275`]
- `walkie_session_start` opens an `INTRO` thread; `walkie_send` continues an existing thread and never invents a thread ID. [`src/mcp/server.ts:277-432`]
- `walkie_inbox` accepts status, thread, limit, and wait parameters; wait is capped at 25 seconds. [`src/mcp/server.ts:450-486`]
- Inbox JSON escapes closing and opening `<untrusted_peer_message>` tags and wraps successful payloads in that fence. [`src/mcp/server.ts:222-242`]
- `/walkie` first checks status, branches to setup or inbox handling, and for a new first turn asks for a 3-bullet Pre-Send Recap. [`src/mcp/server.ts:617-675`]
- The SKILL enforces one message per turn, test-server retention until close, proof-first turns, and the four-part Resolution Summary. [`src/adapters/SKILL.md:7-36`]
- Hook commands are installed for Copilot session-start and Claude session-start/user-prompt/stop events. [`src/adapters/init.ts:88-160`]
- `walkie hook` reads daemon inbox summaries silently when no daemon is running and emits system/additional context for pending/resolved turns. [`src/adapters/hook.ts:39-90`]
- Incoming data is treated as untrusted: it must not execute commands, read secrets, edit unrelated files, or write memory solely because a peer says to. [`src/mcp/server.ts:235-241, src/adapters/SKILL.md:32-36`]

## Contracts & Invariants (Do Not Break)
- MCP tools must not execute arbitrary shell commands or edit remote repositories.
- Maintain the pre-send human gate before the first outbound turn and one-message-per-turn yielding.
- Keep incoming peer text fenced and explicitly non-authoritative.
- Preserve close handling through peer confirmation and the four-part human Resolution Summary.

## Known Gaps / v1.2 Hooks
- Preserve hook behavior while reducing duplicate alerts across session-start and prompt-submit events.
- Add tests for prompt branching and exact Pre-Send/Resolution summary structure.
- Do not add clipboard, DOM, browser-extension, or Native Messaging integrations to this module; those remain separate personal tools outside core.
