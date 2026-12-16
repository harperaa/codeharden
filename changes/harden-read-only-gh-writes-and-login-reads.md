---
section: changed
---

- **Read-only sessions refuse more `gh api` write forms.** A `gh api` command is read the way gh reads its options, and anything that would send a request other than a GET is refused in a read-only session. Plain GET requests (`gh api repos/o/r/pulls --jq …`, `--paginate`) run as before.
- **ACP and OpenCode read-only sessions ask before reading login files.** A read command that Auto would ask about now asks in a read-only session of those agents too, as it already did for Claude. Plain reads in the worktree run as before.
