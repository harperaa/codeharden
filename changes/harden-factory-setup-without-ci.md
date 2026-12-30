---
section: changed
---

- **Setting up a factory tells you when the project has no CI.** The factory doesn't merge a pull request without CI while **Require CI** is on, so a new app's first pull request used to stop without warning. The guided setup now says so and shows a card with two ways on: add a CI workflow as the factory's first issue, or turn **Require CI** off for this project.
- **A pull request held for want of CI says what to do.** Its CI check and the inbox message name the same two ways out. The setting is now called **Require CI** (it was "Wait for configured CI"), and its help says what turning it off means: a pull request can then merge before any check has reported, even if the project has CI.
