---
section: added
---

- **Verification mode** for pull requests made outside the software factory: a switch on the project manager's strip (software and dark factory projects, off by default, a person's switch on this computer only) verifies every pull request a project's session opened with the factory's checks, an independent reviewer and fix rounds, and reports the commit status `CodeHarden verification`. It never merges.
- The project manager's `verify_pull_request` verifies a named pull request once, on request, and `get_verification` shows where it stands. A pull request from outside the project's sessions is reviewed read-only, in a sandbox only.
- Every verification is recorded from the first run (checks and their causes, fix rounds, findings, lessons, merges before verification passed and reverts), and **Start a new record** carries the old record's lessons over.
