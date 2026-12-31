---
section: fixed
---

- **Commands inside a session's own worktree no longer ask "Accesses CodeDen's own home".** A name that starts with three dots, such as Go's `./...` in `go build ./...` or `go test ./...`, was read as climbing out of the worktree into CodeDen's home, so it stopped for an approval at every level, Full included. It now runs like any other command in the worktree (#235).
- **CodeDen's own home is now refused at every level instead of asked about.** Reading, writing or listing its database, settings, credentials, the orchestrator's folder or another session's worktree is turned down with a message that says to stay in the session's own worktree, for every agent and every permission level, Full included. Nobody is asked, so an unwatched session no longer waits on such an approval (#235).
- **Every session is told to stay inside its own folder.** The instructions each session gets say to run commands only in its worktree, to keep scratch files in the worktree's `.tmp/` folder and to stay out of `/tmp`, `../` and other worktrees, and to edit files with the file-edit tool rather than an inline script (#235).
- **The approval for an inline script now says what to check.** An inline interpreter script (`python3 - <<'EOF'`, `node -e`) that writes files and mentions a path outside the worktree asks at Auto, and at Full when the script itself changes that path. The reason now reads "Runs an inline script that writes files and mentions <path>, outside the worktree" (#235).
