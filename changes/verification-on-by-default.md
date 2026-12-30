---
section: changed
---

- **Verification is on by default** in software and dark factory projects on GitHub where nobody ever chose. If you switched it off, it stays off. The inbox tells you once per project that it is on, that reviews and fix rounds use your provider quota, and where the switch is.
- **A pull request nothing could judge ends as "not verified"** when CI never ran or no reviewer was available, with the reason on the Verification page and in its commit status (a project without CI gets no status then). A CI check that failed is always treated as a failure. It is no longer a question for you: where you switched verification on yourself, the project manager hears of it first.
- **Switching verification off** also finishes the commit statuses it left pending and resolves what it had asked in the inbox.
- **The Dashboard's Merge** no longer waits for verification's own status, and is offered only once every CI check the project needs has passed.
