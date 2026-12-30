---
section: added
---

- **Sessions hear when CI finishes.** When the checks of a session's open pull request fail, the session is woken with the failing checks, also when a project manager, the orchestrator or an automation started it. That happens once per commit and at most three times per pull request. With the new `wake_on_checks` tool, an agent or its project manager can ask to be woken when the checks pass, so the agent ends its turn instead of polling. Checks count as passed only once every CI check the project lists or requires has reported, and the `CodeHarden verification` status is never taken for CI.
