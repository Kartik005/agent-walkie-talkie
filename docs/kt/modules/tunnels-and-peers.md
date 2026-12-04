# Tunnels and Peers

## Owning Files (paste these alongside this KT file)
- `src/cli.ts:160-269`
- `src/daemon/tunnel.ts:19-161`
- `src/daemon/server.ts:116-143,208-235,280-335`
- `src/daemon/registry.ts:35-172`

## Current Behavior (Code-Verified)
- `host` stops an existing repo daemon, chooses a free port, creates a random `wlk_*` token, starts the daemon, and prints a join command. [`src/cli.ts:160-186`]
- If `--public-url` is absent, host starts `cloudflared`; ngrok is attempted only as a fallback. [`src/cli.ts:172-184, src/daemon/tunnel.ts:151-161`]
- Join requires a peer token for remote URLs, chooses a local port, creates its own local token, and optionally starts a reverse tunnel. [`src/cli.ts:188-237`]
- Join loopback URLs do not start a tunnel and use `http://127.0.0.1:<port>` as the callback. [`src/cli.ts:228-237`]
- Direct `daemon --public-url` auto-generates a token unless `--insecure=true` disables it. [`src/cli.ts:270-290`]
- Tunnel startup tries cloudflared Quick Tunnels, then ngrok; an explicit `--public-url` bypasses both processes. [`src/daemon/tunnel.ts:19-161`]
- `/handshake` validates peer payload and registers URL, token, and label on the joiner's daemon. [`src/daemon/server.ts:208-235`]
- `/local/connect` also registers runtime peers but requires the daemon to have `--public-url` for remote targets unless using loopback. [`src/daemon/server.ts:280-335`]
- Peer discovery merges live registered peers with runtime handshake peers. [`src/daemon/server.ts:150-169`]
- Registry data is `~/.walkie/local-peers.json`; temp writes use mode `0o600`, then POSIX `chmod` also uses `0600`. [`src/daemon/registry.ts:35-65`]
- Windows skips `chmod`; it does not establish NTFS ACL equivalence. [`src/daemon/registry.ts:61-65`]
- Registration removes same-port or same-repo entries before appending; stale registry entries are removed after failed health probes. [`src/daemon/registry.ts:72-119`]
- Duplicate peer names are disambiguated with `:<port>`. [`src/daemon/registry.ts:127-151`]
- Free-port selection starts at 6789 and checks 50 candidates with loopback listeners. [`src/daemon/registry.ts:156-172`]

## Contracts & Invariants (Do Not Break)
- Terminal code owns tunnel credentials and public URLs; MCP/status exposes logical peer names.
- Keep tunnels ephemeral and peer bindings runtime-only rather than in repository config.
- Preserve host/join 1-to-1 handshake and loopback-only control surfaces.
- Keep duplicate worktrees distinguishable without altering the underlying repository binding.

## Known Gaps / v1.2 Hooks
- Formalize disconnect/reconnect and stale tunnel cleanup beyond Ctrl+C shutdown.
- Decide whether `--insecure=true` remains available for raw public daemon use.
- Add explicit cleanup and recovery for partial cloudflared/ngrok startup failures.
- Consider registry recovery when a port is reused by a different daemon.
