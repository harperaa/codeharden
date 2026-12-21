---
section: added
---

- **Verification preflight**: with verification mode on, `create_pull_request` checks protected paths, size and the test-results section before anything is committed, pushed or opened. A failure refuses once with how to fix it; calling again with the same change opens the pull request anyway, with the failures recorded. Preflight's own errors never keep a pull request from opening.
- **Outside review tools**: review bots and code scanners a person confirmed in the project's verification settings have their findings recorded, carried into fix rounds by tool, place and link (never their text), and followed until they are resolved, fixed, dismissed or confirmed addressed by a person.
- A high or critical code scanning alert that arrives after a pull request's verification passed starts a new full run on that head and turns the `CodeHarden verification` status from success to failure.
