---
section: security
---

- **A second factor on the desktop installers' release approval.** A real run of the "Desktop installers" workflow now signs and publishes only when the repository owner's approval of the `release` environment carries the current six-digit code of an authenticator app as its comment. The code is checked against the environment secret `RELEASE_TOTP_SECRET` before anything is checked out, and a run without the secret stops. Each fork makes its own key before its first real run; `scripts/harden/setup-fork.sh` checks by name that the secret exists. Steps: `docs/codeharden-desktop-release.md`, "The release code".
