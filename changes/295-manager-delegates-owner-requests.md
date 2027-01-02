---
section: fixed
---

- **The project manager hands owner requests to an agent.** A request that needs a write, a pull, or a restart of the local preview becomes an agent brief. The manager stays read-only. `start_session` still starts a new worktree by default, and `workspace: "repo_root"` starts a session in the project checkout when the request is to update or inspect that checkout. ACP policy denials carry the policy reason on the permission answer, and a quoted `|` in a read-only `gh --jq` is allowed on macOS and Linux.
