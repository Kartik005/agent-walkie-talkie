# Security Policy & Boundaries (`agent-walkie`)

This document describes the enforced security controls and explicit trust boundaries verified in the current `feat/v1.3` codebase.

## Enforced Controls

### 1. Loopback Control Plane & Remote Auth (WT-01)
- **Control Secret (`<dataDir>/local-secret`):** Every daemon generates and persists a 32-byte hex secret (`0600` mode on POSIX) in `src/daemon/auth.ts`. All `/local/*` endpoints and `POST /_shutdown` require `X-Walkie-Local-Secret` or `Authorization: Bearer`, verified via `crypto.timingSafeEqual` (with byte-length check). Secrets are never written to `~/.walkie/local-peers.json`.
- **Browser / Proxy Hardening (`validateLocalControl`):** Control routes reject non-loopback `remoteAddress` values, reject forwarded proxy headers (`x-forwarded-for`, `cf-connecting-ip`, `forwarded`, `x-real-ip`), validate exact loopback `Host` (`localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>`), reject cross-origin `Origin` / `Referer` headers, and enforce `Content-Type: application/json` on `POST`/`PUT` `/local/*` requests.
- **Remote Tunnel Auth (`publicUrl`):** Starting with `--public-url` or attaching a tunnel requires a non-empty `--token` and rejects non-`https://` URLs (unless loopback for tests). When `publicUrl` is set, `POST /handshake` and `POST /message` require `X-Walkie-Token` via `crypto.timingSafeEqual` even when traffic arrives over loopback (`ssh -R` / `socat`), and `x-forwarded-proto: http` is rejected (`403`) on `https://` endpoints.

### 2. Peer Pinning, Token Isolation & Redirect Blocking (WT-02)
- **Handshake-Pinned Callbacks:** `thread.peer_url` is bound once from an authenticated/connected peer at thread creation or handshake (`src/daemon/server.ts`, `src/daemon/store.ts`). Conflicting inbound `callback_url` values cannot mutate an existing thread's route.
- **Scoped Outbound Credentials:** `tokenResolver` attaches tokens strictly for registered `connectedPeers` entries (`sessionToken` fallback removed). Outbound `/local/send` targets must be loopback or registered peers.
- **Strict Redirect Rejection:** All outbound HTTP `fetch` calls across daemon, outbox delivery, registry health probes, tunnel polling, CLI, MCP, and hooks specify `redirect: "error"`.

### 3. Prompt-Injection Fencing & Blind Hooks (WT-03)
- **Untrusted Data Fence:** `walkie_status`, `walkie_inbox`, and `walkie_live_arm` (`collect`) wrap peer-controlled fields in `<untrusted_peer_message peer_id="..." thread_id="...">` blocks with nested closing/opening tags escaped (`src/mcp/server.ts`).
- **Count-Only Hooks & Safe Errors:** `SessionStart`, `UserPromptSubmit`, `Stop`, Antigravity `injectSteps`, and `/local/send` / `/local/inbox` error payloads omit peer `topic`, `summary`, and `agent_id` strings.

### 4. Outbound Secret Scrubber (WT-06)
- `src/protocol/scrubber.ts` redacts common secret patterns (`AWS_SECRET_ACCESS_KEY=`, `DB_PASSWORD=`, `JWT_SECRET=`, `github_pat_`, `ghp_`, `sk-`, bearer/JWT tokens, private keys, and URI passwords up to the last `@`) using horizontal-only separator matching (`[ \t]*[:=][ \t]*`) so empty assignments never consume subsequent lines.

## Explicit Non-Boundaries
- **Tunnel TLS Termination:** Quick tunnels (`cloudflared` / `ngrok`) terminate TLS at the tunnel provider; messages are not end-to-end encrypted in transit before tunnel ingress.
- **Best-Effort Scrubber:** Regex redaction is defense-in-depth, not enterprise DLP; developers and agents must still avoid pasting raw `.env` files, keys, or customer PII.
- **Local Hook Execution:** Editor hooks (`walkie hook`) execute locally under the user's OS account permissions and do not sandbox the host CLI/IDE.
- **Deferred to `0.4.0`:** Single-use join tokens (`WT-24`), exact-payload human approval (`WT-21`), and `LIVE_ARM` `log_path` allowlists (`WT-31`).
