---
section: fixed
---

- **More current-folder path forms are read where they lead.** The approval check now follows more of the ways a POSIX shell and PowerShell name the current folder, and the paths built from it, so the rules for CodeDen's home and for folders outside the worktree apply to them as to the same path written out. Paths that stay inside the worktree run as before.
- **A path that starts with a variable the command doesn't set asks when it leaves that variable's folder.** It asks at Auto and Full; `$X/file` runs as before.
