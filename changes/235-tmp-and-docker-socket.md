---
section: changed
---

- **Each session has a temp folder of its own.** An agent's `TMPDIR`, `TMP` and `TEMP` now point at the session's own folder instead of the system temp folder, so `mktemp` and tools' temp files stay with the session. It is the worktree's `.tmp/` (which git ignores) when that path is short enough for the tools' sockets, otherwise a private folder in `/tmp` that is removed when the session ends. That `.tmp/` is deleted with the worktree when it is cleaned up, so don't keep anything there you need. Takes effect in sessions started after the runner restarts (#235).
- **Writing to the system temp folder now asks.** An explicit write to `/tmp` or the system temp folder in a command (`> /tmp/x`, `cp file /tmp`, `mkdir /tmp/x`, `git worktree add /tmp/x`) asks for approval at Auto and Full, like any other write outside the worktree. Reading there, and tools' own temp files, are unchanged. Codex's sandbox follows the same rule (#235).
- **Giving a container the Docker socket asks at Auto.** `docker run` or `docker compose` with `/var/run/docker.sock` (or a folder holding it) mounted into a container, or `DOCKER_HOST` pointing at it inside one, now asks at Auto; Full still runs it. Plain `docker build`, `docker run -v "$PWD":/app` and `docker compose up`, `down`, `logs` and `exec` are unchanged (#235).
