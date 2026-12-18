---
section: fixed
---

- **New sessions no longer hang in "starting" behind worktree cleanup.** When the home was short of disk space or over its storage budget, a new session's start ran the whole worktree cleanup and waited for it with no time limit, so one removal that hung (a git lock, a process that would not end) left every new session in `starting` with no worktree and no error. A start now waits for the storage check and the cleanup for at most 20 seconds. If the cleanup made room in that time, the session starts as before. If not, the session is queued with the reason, the cleanup carries on in the background, and the session starts by itself once there is room.
