# Locked Decisions & Rejected Ideas (Always Load)

Do not re-propose rejected options below unless the user explicitly reopens them.

| Decision | Status | Rationale |
|---|---|---|
| **No central relay server** | Locked | Zero accounts, zero hosted infra, direct peer-to-peer over ephemeral tunnels or loopback. |
| **No `--lan` bind flag** | Rejected | Daemons always bind `127.0.0.1`. Custom VPN/reverse-proxy escape hatch is `--public-url <url>`. |
| **No static `peers: {}` in repo config** | Rejected | Peer bindings are runtime-only (ephemeral tunnels or `~/.walkie/local-peers.json`) so tunnel URLs/tokens never leak into git. |
| **No auto-clipboard in `walkie host`** | Locked (v1.1) | `walkie host` prints the `walkie join` line to stdout; avoids OS clipboard binary fragility in core `host`. |
| **Peer names exclude `@branch`** | Locked | Logical peer binding uses service name (`billing-service`); branch lives in envelope `agent_id` (`dev@billing-service:main`). |
| **Two-way close & loop guard** | Locked | `max_turns` defaults to `16`; `CONFIRM_RESOLVE` and `NEEDS_HUMAN` bypass the cap to prevent close deadlocks. Unknown `thread_id` returns HTTP `404`. |
| **Single `/walkie` entry prompt** | Locked | State-aware prompt handles disconnected setup, inbox processing, and Pre-Send Recap instead of multiple slash commands. |
| **Windows `0600` skipped** | Accepted | `chmodSync(0o600)` is POSIX-only (`src/daemon/registry.ts`); do not claim NTFS ACL enforcement on Windows. |
| **README anti-ad pattern** | Locked | Follow `08-final-pattern.md` (≤ 250 lines, Security ≤ 40 lines, 3-column `Threat \| Control \| Where it stops`, no marketing adjectives, no Q&A FAQ). |
| **Web-to-IDE bridge: outside core** | Rejected for core | `walkie clip`, DOM automation, and browser-extension work remain separate personal-tool ideas. Do not add unattended scraping or core clipboard dependencies to `agent-walkie`. |