# Post-quantum plan for CodeHarden's own crypto

**Status:** plan, measured 2026-12-15 (America/New_York) from a macOS workstation. **Re-measure** any row older than 60 days before relying on it.

This plan covers the connections CodeHarden makes or accepts, the crypto it uses itself, and the runtimes it pins. It does not cover the projects people build with it.

## Summary

The threat that matters today is **harvest now, decrypt later**. Someone records TLS or SSH traffic now and decrypts it once a cryptographically relevant quantum computer exists. Only the **key exchange** decides whether recorded traffic stays confidential. The fix is a **hybrid** key exchange: classical X25519 plus ML-KEM-768 ([FIPS 203](https://csrc.nist.gov/news/2024/postquantum-cryptography-fips-approved)). The connection stays confidential unless both are broken.

- TLS 1.3: `X25519MLKEM768` (codepoint `0x11EC`, [RFC 10024](https://www.rfc-editor.org/rfc/rfc10024.html)).
- SSH: `mlkem768x25519-sha256` ([RFC 10042](https://www.rfc-editor.org/info/rfc10042/)).

Signatures are not a harvest-now risk: certificates, JWTs, code signing, npm provenance and SSH host keys. A recorded signature can't be forged after the fact. They matter once a quantum attacker exists, so we track the vendors' ML-DSA plans ([FIPS 204](https://csrc.nist.gov/news/2024/postquantum-cryptography-fips-approved)). Symmetric crypto is already adequate: AES-256, HMAC-SHA256, HMAC-SHA1 in TOTP, scrypt, SHA-256 and SHA-512 integrity checks, and 256-bit random secrets.

### Evaluation in three groups

**1. Already hybrid** (measured unless marked):

- **Our clients:**
  - Node 24.22.1 (OpenSSL 3.5.9). This runs the CLI install of the server and the runner.
  - Electron 45.5.0's own Node 24.22.3 (BoringSSL). This runs the server and the runner inside the desktop app.
  - Claude Code 2.1.341.
  - `gh` 2.101.0 (Go 1.27.1).
  - The Cursor agent's bundled Node 26.12.1 (inferred from its OpenSSL 3.5.9).
- **Provider endpoints:**
  - Anthropic (`api.anthropic.com`, `claude.ai`, `platform.claude.com`, `console.anthropic.com`).
  - OpenAI (`api.openai.com`, `auth.openai.com`, `chatgpt.com`).
  - Google (`generativelanguage.googleapis.com`).
  - Cursor (`api.cursor.com`, `api2.cursor.sh`).
  - `opencode.ai`.
  - ElevenLabs.
- **Packages and downloads:**
  - npm (`registry.npmjs.org`).
  - Hugging Face (local voice model).
  - GitHub's content hosts (`raw.githubusercontent.com`, `gist.githubusercontent.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`; desktop update downloads and release notes).
  - `nodejs.org`, `releases.electronjs.org`, PyPI, `deb.debian.org`.
- **Sandbox, Secure Foundation and Docker services:**
  - Vercel (`api.vercel.com`).
  - Cloudflare (`api.cloudflare.com`).
  - Doppler, Clerk.
  - Docker Hub's registry and auth (`registry-1.docker.io`, `auth.docker.io`).
- **SSH to GitHub:** the server side accepts `mlkem768x25519-sha256`.

**2. Classical, but ours to fix:**

| What | Measured | Fix |
|---|---|---|
| SSH from macOS to GitHub | `ecdh-sha2-nistp256` by default: `/etc/ssh/crypto.conf` line 9 puts it first. With `KexAlgorithms ^mlkem768x25519-sha256,…` the same connection negotiates `mlkem768x25519-sha256` | Per-user `~/.ssh/config` note (PR d) |
| The runtime floor | `engines.node` is `>=24` and the CLI refuses only Node majors below 24. Node 24.0 to 24.4 ship OpenSSL 3.0, which has no ML-KEM, so on them every TLS link from the server and the runner is classical | Raise the floor to Node 24.5.0 in `engines`, the CLI check and a guard test (PR a) |
| No guard keeps the hybrid default | Nothing sets `ecdhCurve` or TLS `groups` today (a full search is clean). One such option would replace the hybrid default for every connection that uses it | Guard test in `pnpm test` (PR a) |
| Apple Git and `/usr/bin/curl` on macOS (LibreSSL 3.3.6) | Client offers `x25519` only. Against Cloudflare's trace endpoint: `kex=X25519` | On the owner's machine, use SSH remotes for GitHub. Use Homebrew git or Node-based tools for HTTPS (PR d) |

**3. Vendor-blocked: track, re-measure:**

| What | Measured | Effect on CodeHarden |
|---|---|---|
| GitHub HTTPS (`github.com`, `api.github.com`, `codeload.github.com`, `uploads.github.com`, `ghcr.io`) | Refuses a hybrid-only offer (alert 40) and negotiates `X25519` | GitHub polling (Octokit), `gh`, every git-over-HTTPS fetch, clone and push. This includes the sandbox git broker, the upstream sync, the release, all workflows and the installer upload. The desktop update feed is read from `github.com`; its files come from hybrid hosts |
| Docker Hub's image download CDN (`production.cloudflare.docker.com`) | TLS 1.2 with `X25519` only | Image pulls for the Docker sandbox (`node:24-bookworm-slim`). The image is public, so there is little to harvest |
| Codex CLI 0.167.2 on macOS | Its HTTPS client offered TLS 1.2 with P-256/P-384/P-521 and no hybrid (custom provider path). Its built-in OpenAI path is **unknown**: the probe could not redirect it | Codex sessions' traffic to OpenAI may be classical even though OpenAI's servers are hybrid |
| Signatures everywhere | Certificates are ECDSA P-256 or RSA-2048/4096. SSH host keys are Ed25519. Apple and Windows code signing and npm provenance are classical | Future forgery risk, not harvest-now. Track ML-DSA |

**Unknown, to measure (PR b):**
- OpenCode's Bun runtime as a client.
- Git and OpenSSL inside the Docker image (Debian bookworm) and inside Vercel Sandbox images.
- The outbound side of Vercel's per-sandbox credential proxy.
- The key exchange of an owner's remote-access reverse proxy.

## Why key exchange first, signatures later

| Primitive | Quantum attack | When it matters | Our position |
|---|---|---|---|
| Key exchange (ECDHE X25519/P-256) | Shor's algorithm recovers session keys | **Now.** Recorded traffic can be decrypted later | Hybrid on every link we control; track the rest |
| Signatures (RSA, ECDSA, Ed25519) | Shor's algorithm forges signatures | Only once an attacker exists; nothing to harvest | Vendors migrate to ML-DSA; we track |
| Symmetric, MACs and hashes (AES-256, HMAC, SHA-256/512, scrypt) | Grover's algorithm at most halves the security level | Not a practical concern at these sizes | No change |

## Versions measured on this machine

| Component | Version | Key exchange it offers |
|---|---|---|
| Node.js (CLI install, dev, release scripts) | 24.22.1, OpenSSL 3.5.9 | `X25519MLKEM768` first (measured) |
| Electron (desktop app; server and runner run as Electron-as-Node) | 45.5.0: Node 24.22.3, Chromium 156.0.8078.109, BoringSSL | `X25519MLKEM768` first (measured) |
| OpenSSH (macOS system) | OpenSSH_10.3p1, LibreSSL 3.3.6 | `ecdh-sha2-nistp256` chosen by default; `mlkem768x25519-sha256` when put first (measured) |
| OpenSSL CLI used for probes | Homebrew OpenSSL 4.1.0 | n/a |
| Apple Git / curl | git 2.54.0 (Apple Git-157), curl 8.7.1, LibreSSL 3.3.6 | `x25519` only (measured) |
| `gh` | 2.101.0, Go 1.27.1 | `X25519MLKEM768` first (measured) |
| Docker client and daemon | 29.10.1, Go 1.27.4 | Hybrid by Go ≥1.24's default (inferred) |
| Claude Code | 2.1.341 | `X25519MLKEM768` first (measured) |
| Codex CLI | 0.167.2 | TLS 1.2, NIST curves only, on the measured path |
| Cursor agent | bundles Node 26.12.1, OpenSSL 3.5.9 | Hybrid (inferred) |
| OpenCode | 2.5.1 (Bun) | Unknown |

Pins in the repository today:
- `engines.node`: `>=24` (root and `apps/cli`).
- `.nvmrc`: `24`.
- `apps/cli/src/main.ts`: refuses Node majors below 24.
- Workflows: every `actions/setup-node` uses `node-version: 24`, which resolves to the newest 24.x.
- Docker sandbox image: `FROM node:24-bookworm-slim`, a floating tag.
- `electron`: `45.5.0`.
- `packageManager`: `pnpm@10.12.1`.
- No Go module.

Why the floor is a post-quantum control:
- [Node 24.5.0](https://nodejs.org/en/blog/release/v24.5.0) is the first 24.x on OpenSSL 3.5, and 22.20.0 the first 22.x.
- [OpenSSL 3.5's default key shares](https://openssl-library.org/news/openssl-3.5-notes) are `X25519MLKEM768` and `X25519`.
- Go has offered `X25519MLKEM768` by default since [1.24](https://go.dev/doc/go1.24).
- Electron uses BoringSSL, whose defaults offered hybrid in the measured 45.5.0.
- Setting `ecdhCurve` or TLS `groups` replaces those defaults, so we never set them.

## Inventory

"Measured" means a real handshake on 2026-12-15 (method at the end). "Inferred" means it follows from a measured fact plus a cited vendor or runtime default. "Unknown" means not observable from here.

### Local links (no network crypto involved)

| # | Link / component | Where | Crypto today | Status |
|---|---|---|---|---|
| L1 | Browser or desktop window ↔ local server | `apps/server/src/network/listener.ts`, `server.ts` | Plain HTTP/WS on `127.0.0.1` (or `0.0.0.0` only with network access switched on). No TLS | Loopback: no key exchange to harvest |
| L2 | Install token | `apps/server/src/token.ts` | `randomBytes(32)` (256 bits), file mode 0600, `timingSafeEqual`. Cookie `httpOnly`, `SameSite=Strict` | PQ-adequate |
| L3 | Runner protocol | `apps/runner/src/runner.ts`, `apps/server/src/runner/transport-loopback.ts` | `ws://127.0.0.1` with a per-start 256-bit bearer token from a 0600 lock file, `timingSafeEqual` | Loopback; PQ-adequate |
| L4 | Docker sandbox link | `apps/server/src/execution/docker/` | `docker exec -i … runner-link`, JSON over stdio. No network | n/a |
| L5 | Desktop browser relay | `apps/desktop/src/main/browser/relay-server.ts` | WS on 127.0.0.1, 256-bit per-session secret, `timingSafeEqual` | Loopback; PQ-adequate |
| L6 | Keychain | `@napi-rs/keyring` (`apps/server/src/services/secrets.ts`), service `codeharden` | OS keychain (macOS Keychain, Windows Credential Manager, Secret Service) | Local; OS-managed |

### Remote access

| # | Link | Where | Measured / status | Who controls | Action |
|---|---|---|---|---|---|
| R1 | Another device → this computer through a reverse proxy that ends TLS (for example Tailscale Serve) | `apps/server/src/security.ts`, `docs/remote-access.md` | **Unknown**: depends on the proxy and the remote browser. Chrome 131+, Firefox 132+ and Apple OS 26 offer `X25519MLKEM768`; Tailscale peer handshakes are hybrid from v1.106 per [Tailscale](https://tailscale.com/docs/concepts/post-quantum-cryptography) | Owner (proxy), vendors | Measure the configured `https://` origin with the check script (PR b) |
| R2 | Remote session tokens and password | `network/store.ts`, `network/password.ts` | Tokens are `randomBytes(32)` with only SHA-256 stored. Password is scrypt (N=2^15, r=8, p=1, 16-byte salt) with `timingSafeEqual` | Us | None (symmetric, PQ-adequate) |

### Agent providers and their CLIs

| # | Link | Where | Measured | Status | Who controls | Action |
|---|---|---|---|---|---|---|
| P1 | Claude Code (spawned through the Agent SDK) → Anthropic | `packages/providers/src/claude/` | Client offers `X25519MLKEM768` first (2.1.341). Servers `api.anthropic.com`, `claude.ai`, `platform.claude.com`, `console.anthropic.com`: `X25519MLKEM768` | ✅ Hybrid | Anthropic | Re-measure the client each release (PR b) |
| P2 | Codex CLI (`codex app-server`) → OpenAI | `packages/providers/src/codex/` | Client 0.167.2 on macOS: TLS 1.2, P-256/384/521, no hybrid (custom-provider path; built-in path unknown). Servers `api.openai.com`, `auth.openai.com`, `chatgpt.com`: `X25519MLKEM768` | ❌ Client classical (as measured) | OpenAI | Track; re-measure each release |
| P3 | Cursor agent → Cursor | `packages/providers/src/cursor/` | Bundles Node 26.12.1, OpenSSL 3.5.9 (inferred hybrid client). `api.cursor.com`, `api2.cursor.sh`: `X25519MLKEM768` | ✅ Hybrid (inferred client) | Cursor | Re-measure |
| P4 | Gemini CLI (`gemini --acp`) → Google | `packages/providers/src/gemini/` | Not installed here. It runs on the user's Node, so hybrid follows from Node ≥24.5/22.20 (inferred). `generativelanguage.googleapis.com`: `X25519MLKEM768` | ✅ Hybrid (inferred) | Google + user's Node | None |
| P5 | OpenCode → its configured providers | `packages/providers/src/opencode/` | Bun runtime; client **unknown**. `opencode.ai`: `X25519MLKEM768` | ❓ Unknown client | OpenCode | Measure with the client-offer probe (PR b) |
| P6 | Server's direct calls: OpenAI images and transcription, Gemini images, ElevenLabs voice | `packages/providers/src/image/`, `apps/server/src/services/voice/voice-service.ts` | From Node 24.22.1 and from Electron 45.5.0: `X25519MLKEM768` to `api.openai.com`, `generativelanguage.googleapis.com`, `api.elevenlabs.io` | ✅ Hybrid | Us (runtime) + vendors | Keep the floor (PR a) |
| P7 | Local Whisper download (npm tarball, Hugging Face model) | `apps/server/src/services/voice/local/` | `registry.npmjs.org`, `huggingface.co`, `cas-bridge.xethub.hf.co`: `X25519MLKEM768`. Files checked against pinned SHA-256 | ✅ Hybrid | Us + vendors | None |
| P8 | Browser dictation (Web Speech) | `apps/web/src/lib/voice/engines.ts` | The browser's own speech service; outside our code | ❓ Browser-dependent | Browser vendor | None |

### GitHub and git

| # | Link | Where | Measured | Status | Who controls | Action |
|---|---|---|---|---|---|---|
| G1 | GitHub API (Octokit polling, release notes, gist import) | `apps/server/src/services/github/`, `packages/contracts/src/harden-channel.ts`, `automations/import-link.ts` | `api.github.com`: hybrid-only refused, `X25519`. `raw.githubusercontent.com`, `gist.githubusercontent.com`: `X25519MLKEM768` | ❌ Classical (API) | GitHub | Track |
| G2 | `gh` CLI (token lookup, Secure Foundation checks, all `scripts/harden/` sync and release scripts) | `services/github/auth.ts`, `scripts/harden/*.sh` | Client (Go 1.27.1) offers `X25519MLKEM768` first; GitHub endpoints classical | ❌ Classical (vendor side) | GitHub | Track |
| G3 | git over HTTPS: project clone, fetch and push; sandbox git broker (always HTTPS for GitHub); upstream sync; `release.sh` | `apps/runner/src/workspace/clone.ts`, `runner/git/ops.ts`, `services/git-broker.ts`, `scripts/harden/` | `github.com`, `codeload.github.com`: classical. Apple Git client: `x25519` only | ❌ Classical | GitHub (server); us (client choice on macOS) | Track GitHub. Use SSH remotes on the owner's machine (PR d) |
| G4 | git over SSH (when a project's `origin` is SSH; CodeHarden sets no SSH options) | system `ssh` | macOS default `ecdh-sha2-nistp256`; with `KexAlgorithms ^mlkem768x25519-sha256,…`, `mlkem768x25519-sha256`. Host key `ssh-ed25519` | ❌ Classical by default; ✅ fixable | Us (user config) | PR d |

### npm, self-update and release

| # | Link | Where | Measured | Status | Action |
|---|---|---|---|---|---|
| N1 | Update check (`dist-tags`) | `apps/server/src/services/updates/registry.ts` | `registry.npmjs.org`: `X25519MLKEM768` (Node and Electron clients) | ✅ Hybrid | None |
| N2 | Self-update (`npm install … --prefix <staging>`) | `services/updates/installer.ts` | npm on the user's Node → hybrid; integrity per npm's lockfile checks | ✅ Hybrid | Keep the floor (PR a) |
| N3 | Registry install without npm (Claude SDK on desktop) | `packages/providers/src/util/registry-install.ts` | Hybrid; `dist.integrity` SHA-512 checked | ✅ Hybrid | None |
| N4 | Publish (`.github/workflows/harden-release.yml`; by hand `scripts/harden/publish.sh`, `npm-release.mjs`) | GitHub runner; owner's machine | npm Trusted Publishing, or web sign-in and publish by hand, on Node 24 → hybrid | ✅ Hybrid | None |
| N5 | Release commit and tag (`scripts/harden/release.sh`) | owner's machine | `git push` and `gh` to GitHub: classical (G2, G3) | ❌ Vendor | Track; SSH push is hybrid with PR d |

### Desktop app

| # | Link / item | Where | Measured / status | Action |
|---|---|---|---|---|
| D1 | Server and runner inside the app (Electron-as-Node, BoringSSL) | `apps/desktop/src/main/server-process.ts` | Client offers `X25519MLKEM768` first; real handshakes to OpenAI, ElevenLabs, npm and Vercel hybrid; GitHub classical | Guard the Electron line in the floor test (PR a) |
| D2 | Update feed (electron-updater 6.8.11, GitHub provider) | `apps/desktop/src/main/updates/`, `electron-builder.config.mjs` | Feed metadata from `github.com` (classical); files from `release-assets.githubusercontent.com` / `objects.githubusercontent.com` (hybrid). SHA-512 from the feed; macOS self-update requires a Developer ID signature | Track GitHub |
| D3 | Code signing and notarisation (Apple Developer ID, Windows Authenticode) | `electron-builder.config.mjs`, `scripts/harden/mac-sign.mjs` | RSA/ECDSA signatures: not harvest-now | Track Apple and Microsoft ML-DSA plans |
| D4 | Cookie encryption fuse | `electron-builder.config.mjs` | OS-keyed symmetric encryption, local | None |

### Cloud sandboxes

| # | Link | Where | Measured | Status | Action |
|---|---|---|---|---|---|
| S1 | Server → Vercel API (`@vercel/sandbox` SDK, `/v2/teams`) | `apps/server/src/harden/sandboxes/drivers/vercel/` | `api.vercel.com`: `X25519MLKEM768` (Node and Electron) | ✅ Hybrid | None |
| S2 | Public preview link (`https://<sub>.vercel.run`) → runner gate | `apps/runner/src/harden/gate.ts` | Vercel's edge (inferred hybrid from `vercel.com` / `api.vercel.com`); per-sandbox host not measured. Gate token 256-bit, SHA-256 stored, `timingSafeEqual`; cookie `__Host-`, `Secure` | ✅ Hybrid (inferred) | Measure a live preview host (PR b) |
| S3 | Sandbox egress through Vercel's credential proxy (per-sandbox CA) | `packages/contracts/src/harden-sandboxes-proxy.ts` | Proxy's outbound key exchange: **unknown**. Allowlisted hosts measured hybrid except GitHub | ❓ Unknown | Ask Vercel; track |
| S4 | Docker sandbox image pull and contents | `apps/cli/docker/Dockerfile` | Registry and auth hybrid; download CDN TLS 1.2 `X25519` (vendor). Node in the image: newest 24.x (hybrid, inferred). Debian bookworm's git: **unknown** | ❌/❓ | Measure; owner decision 4 |
| S5 | Cloudflare and Upstash sandboxes | `packages/contracts/src/harden-sandboxes.ts`, `runners.ts` | No driver or client yet. `api.cloudflare.com`: `X25519MLKEM768` | n/a | Measure when a driver lands |

### Secure Foundation, webhooks, other outbound

| # | Link | Measured / status |
|---|---|---|
| F1 | Doppler, Clerk, Convex and Vercel CLIs (spawned through `npx` or installed) | `api.doppler.com`, `api.clerk.com`, `api.vercel.com`: `X25519MLKEM768`. The CLIs run on the user's Node (hybrid with the floor) or Go ≥1.24 |
| F2 | Webhooks | None inbound; GitHub is polled. Nothing to sign or verify |
| F3 | Public link fetch (automation import, remote images) | `apps/server/src/network/public-fetch.ts`: `node:https` with default TLS settings (hybrid offered); the server side depends on the host |
| F4 | MCP HTTP proxy to configured MCP servers | `apps/runner/src/mcp/proxy.ts`: Node default client (hybrid offered); the server side depends on the host |
| F5 | Telemetry | None |

### App crypto (symmetric, already adequate)

| Item | Where | What |
|---|---|---|
| Install, runner, MCP, remote-session, preview-gate and public-link tokens | `token.ts`, `runner.ts`, `mcp/tokens.ts`, `network/store.ts`, `harden/sandboxes/public-links.ts` | `randomBytes(32)` (256 bits); stored as SHA-256 where persisted |
| Remote-access password | `network/password.ts` | scrypt N=2^15, r=8, p=1, 32-byte key |
| Release approval code | `scripts/harden/release-code.mjs` | TOTP (RFC 6238, HMAC-SHA1, 30 s, 6 digits), compared in constant time |
| Download integrity | `voice/local/download.ts`, `registry-install.ts`, electron-updater | SHA-256 pins, npm SHA-512 integrity, feed SHA-512 |
| TLS options | whole repository | No `ecdhCurve`, `DEFAULT_ECDH_CURVE`, TLS `groups`, `sigalgs` or `curl --curves` anywhere (searched 2026-12-15) |

## What this does not protect

- **Data at rest and the endpoints.** Hybrid key exchange protects data in transit only. It does nothing for a compromised machine, a leaked keychain entry, a stolen token file or a malicious dependency.
- **Traffic already recorded** over classical links (GitHub HTTPS, macOS SSH defaults, a classical provider CLI) stays open to future decryption. Long-lived secrets that crossed those links can be rotated to limit that; the GitHub token is the main one.
- **Classical peers.** A hybrid client still gets classical key exchange from a classical server, and the other way round. A link is only as strong as the side that lags.
- **Authentication.** Certificates, code signatures, npm provenance, SSH host keys and GitHub tokens stay classical until vendors ship ML-DSA. That is a future forgery risk, not a harvest-now risk.
- **Inside vendors** (Vercel's sandbox proxy, provider back ends, GitHub Actions runners' own links) is outside our view.
- **How much we send.** Keeping data off classical links, for example not pasting secrets into issues or pull requests, still matters.

## PR sequence

| PR | What | Status |
|---|---|---|
| Plan (this) | This document | #179 |
| a | **Runtime floor and guard.** `engines.node` `>=24.5.0` (root, `apps/cli`); the CLI refuses Node below 24.5.0 with a reason. A Vitest guard (`scripts/harden/pq-runtime-floor.test.mjs`, in `pnpm test`) checks four things: the floor in both `engines` fields, the CLI and the setup check; `.nvmrc`, every workflow `node-version` (major 24, or an explicit version at or above the floor) and the Dockerfile's `node:` image; Electron's major at or above the measured 45; and no `ecdhCurve`, `DEFAULT_ECDH_CURVE`, TLS `groups` option, `curl --curves`, `openssl -groups/-curves` or replacing SSH `KexAlgorithms` list in tracked source, scripts and workflows. No workflow file changes | #180 |
| b | **Hybrid check script.** Real handshakes after start or deploy: the endpoints above, the remote-access origin, a live preview host, and a local client-offer probe for the provider CLIs. Each link is labelled measured, inferred or unknown, and the run exits non-zero only on a link we control. It reuses `scripts/pq-check.mjs` from the secure-vibe-coding-OS `feat/pq-secure-defaults` work, adapted minimally | **Deferred** until that work merges |
| c | **Tracking file** (status, history, regressions per component), reusing that work's `pq-status` tracker | **Deferred** until that work merges |
| d | **SSH git remotes.** Why GitHub over SSH is hybrid and HTTPS is not; the macOS `~/.ssh/config` `KexAlgorithms ^mlkem768x25519-sha256,sntrup761x25519-sha512` note with its verify command; Apple Git's classical client (`docs/security/SSH-GIT-REMOTES.md`) | #181 |
| e | **What this does not protect** | In this document (above) |
| Later | Fixes found by PR b: Docker base image, a remote-access note, re-measured vendor rows | After PR b |

## Owner decisions

1. **Refuse or warn below Node 24.5.0?** Recommendation: **refuse**, like the existing refusal below 24. Node 24.0 to 24.4 also miss many security releases.
2. **Offer the runtime floor upstream?** PR a changes three upstream files (`package.json`, `apps/cli/package.json`, `apps/cli/src/main.ts`). Recommendation: **yes**, as an upstream pull request after it merges here, since every install benefits. The guard test is fork-only and stays here.
3. **Switch this repository's own `origin` to SSH?** It is HTTPS today, which is classical to GitHub. Recommendation: **yes** on the owner's machine, together with PR d's `~/.ssh/config` line. Keep the sync and release scripts' anonymous HTTPS reads of upstream: they carry no secret and SSH would need a key in automation.
4. **Docker sandbox base image (`node:24-bookworm-slim`).** Recommendation: **measure first** (PR b). Moving to a newer Debian only helps git once GitHub HTTPS is hybrid, so it is not urgent.
5. **Codex's classical client on macOS.** Recommendation: **track** and re-measure each Codex release with PR b's probe. Raise it with the vendor only through its normal public feature channel, as a posture request.
6. **Workflow files.** Recommendation: **no change.** `node-version: 24` already resolves to a hybrid-capable Node, and PR a's guard checks it from `pnpm test`.
7. **A hybrid-only mode** that refuses classical servers. Recommendation: **no.** It would break GitHub today.
8. **Remote access.** Recommendation: add a line to the remote-access docs, once PR b can measure the origin, that a current Tailscale and a current browser give a hybrid link.

## Track list

| Item | Vendor status | Re-check |
|---|---|---|
| GitHub HTTPS hybrid key exchange (API, git, uploads, ghcr.io) | None published; SSH already hybrid ([changelog](https://blog.github.com/changelog/2026-09-22-security-improvements-for-ssh/)) | Quarterly |
| Codex CLI client on macOS | Not published | Each Codex release |
| OpenCode (Bun) client | Not measured | With PR b |
| Docker Hub download CDN | TLS 1.2 today | Quarterly |
| Vercel sandbox proxy outbound | Not published | Ask Vercel |
| Apple system ssh and LibreSSL defaults | `crypto.conf` prefers `ecdh-sha2-nistp256` | Each macOS release |
| ML-DSA for certificates, code signing, npm provenance, SSH host keys | Vendor roadmaps | Yearly |

## How these results were measured

Probes were TLS and SSH handshakes to public hostnames, plus a local listener for client offers. Nothing was written to any remote service.

```bash
# Server support (hybrid-only offer), Homebrew OpenSSL 4.1.0
openssl s_client -connect HOST:443 -servername HOST -tls1_3 -groups X25519MLKEM768 -brief </dev/null
# -> "Negotiated TLS1.3 group: X25519MLKEM768", or "SSL alert number 40" when refused

# Node's default client (and the same script under Electron with ELECTRON_RUN_AS_NODE=1):
#   tls.connect({ host, servername: host, port: 443 }) then socket.getEphemeralKeyInfo()
#   -> { type: "TLSGroup", name: "X25519MLKEM768" } or { type: "ECDH", name: "X25519" }

# SSH
ssh -v -T -o BatchMode=yes git@github.com 2>&1 | grep 'kex: algorithm'
ssh -v -T -o BatchMode=yes -o KexAlgorithms=^mlkem768x25519-sha256,sntrup761x25519-sha512 git@github.com 2>&1 | grep 'kex: algorithm'
```

Client offers (Claude Code, Codex, `gh`, Apple Git, Apple curl, Electron): a local TCP listener on 127.0.0.1 read each ClientHello's `supported_groups` and `key_share` and closed the connection. It never completed a handshake, so no request or credential reached it. Each client was pointed at it with its own base-URL setting or a URL argument, and given a placeholder key. Codex's built-in OpenAI path ignored the override, so that path is unknown.
