---
section: fixed
---

- **Cursor sessions start on a listed model such as Auto.** The model list comes from the CLI, while a session names the same models with other ids (`default[]`, `composer-2.5[fast=true]`, `claude-sonnet-4-6[…]`, `grok-4.6[…]`). Choosing Auto or another listed model, including names the CLI writes differently (`claude-4.6-sonnet-high`, `cursor-grok-4.6-high`), now starts the session on that model. An id the session does not offer no longer stops the start: the session keeps Cursor's default and says so.
