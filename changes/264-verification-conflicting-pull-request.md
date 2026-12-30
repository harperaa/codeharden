---
section: fixed
---

- **Verification says when a conflict is why CI didn't run.** GitHub starts no CI on a pull request with merge conflicts, and verification handed that to you as "CI checks didn't report", or kept waiting when CI had already passed. Now the pull request's session is asked to merge the base branch in and resolve the conflicts, and a verification a project manager asked for ends with that reason.
