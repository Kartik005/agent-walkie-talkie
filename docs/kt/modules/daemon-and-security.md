# Daemon and Security

## Owning Files (paste these alongside this KT file)
- `src/daemon/server.ts:21-93,116-143,175-267,341-476,493-634,642-663`
- `src/protocol/scrubber.ts:1-67`
- `src/daemon/store.ts:15-19,63-120,185-329,330-476`
- `src/daemon/live.ts:1-152`
- `src/protocol/schema.ts:18-21,61-94`
- `src/test/v1.2.test.ts:30-365`

## Current Behavior (Code-Verified)
- Daemon binds `127.0.0.1` by default; `/health`, `/_shutdown`, `/handshake`, `/message`, `/local/*`, outbox, inbox, memory, and live routes are handled in one HTTP server. [`src/daemon/server.ts:116-143,175-267`]
- Loopback checks reject proxy headers `x-forwarded-for` and `cf-connecting-ip`, plus require loopback or IPv6 loopback remote addresses. [`src/daemon/server.ts:88-93`]
- `/_shutdown` and `/local/*` are loopback-only. [`src/daemon/server.ts:196-205,265-267`]
- `/handshake` and `/message` require a valid `X-Walkie-Token` for every non-loopback request, even when no session token exists. [`src/daemon/server.ts:218-221,246-249`, `src/daemon/server.ts:55-58`]
- Raw daemon startup rejects `--public-url` with missing or whitespace-only `--token` before opening the server. [`src/cli.ts:307-325`, `src/daemon/server.ts:122-124`]
- Token comparison uses equal-length buffers and `crypto.timingSafeEqual`. [`src/daemon/server.ts:46-52`]
- `/local/send` requires unknown thread IDs to return 404 and requires targets to be loopback, registered, or bound to the existing thread. [`src/daemon/server.ts:341-404`]
- The payload cap is `64 * 1024` bytes, checked across request chunks. [`src/daemon/server.ts:21,56-64`]
- Scrubber rules cover PEM private keys, Bearer/Basic, DB/HTTP URI passwords, known API prefixes, and key/value secret names. [`src/protocol/scrubber.ts:9-35`]
- Inbox records use `UNREAD`/`CLAIMED`/`ANSWERED`; claims expire after 10 minutes. [`src/daemon/store.ts:15-19,185-249`]
- Incoming dedup uses `message_id` filenames; duplicate receipts do not recreate inbox/thread state. [`src/daemon/store.ts:185-211`]
- Outbox records are disk-first, limit to five attempts, poll every second, and use 1/2/4/8/16-second backoff. [`src/daemon/store.ts:330-476`]
- 4xx delivery fails fast; 5xx/network failures retry, subject to attempt limits. [`src/daemon/store.ts:438-476`]
- Unknown turns set HTTP 404; normal turn cap is 16 with `CONFIRM_RESOLVE` and `NEEDS_HUMAN` exempt. [`src/protocol/schema.ts:18-21,68-88`]
- P1 tests verify SSRF blocking and handshake-bound peers, proxy-header rejection, 64 KB `/message` rejection, scrubber coverage with git SHA preservation, and both resolution bypass intents. [`src/test/v1.2.test.ts:157-365`]

## Contracts & Invariants (Do Not Break)
- Loopback-only controls must not become tunnel-reachable.
- Remote `/handshake` and `/message` must fail closed when a public endpoint has no token.
- Preserve SSRF allowlisting and reject arbitrary unregistered remote send targets.
- Do not claim scrubber/fencing as authorization or end-to-end encryption.
- Preserve crash-safe inbox/outbox state and `message_id` deduplication.

## Known Gaps / v1.2 Hooks
- Automated P0/P1 coverage is complete for the listed invariants; retain and expand it for loopback direct-send edge cases and additional protocol/auth regressions.
- P1 test references: SSRF and peer binding `src/test/v1.2.test.ts:157-207`, proxy headers `src/test/v1.2.test.ts:209-238`, payload cap `src/test/v1.2.test.ts:240-262`, scrubber `src/test/v1.2.test.ts:264-289`, and turn exemptions `src/test/v1.2.test.ts:291-365`.
- Add size limits for memory/live payload data if needed before larger protocol surfaces expose it.
