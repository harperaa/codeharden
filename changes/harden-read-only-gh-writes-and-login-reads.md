---
section: changed
---

- **Read-only sessions refuse more `gh api` forms that write to GitHub.** Fields and request methods written in any form gh accepts (glued to the option, run together with other short options, repeated, or after `=`), and the GraphQL endpoint, are refused in a read-only session. Plain GET requests (`gh api repos/o/r/pulls --jq …`, `-X GET`, `--paginate`) run as before.
- **ACP and OpenCode read-only sessions ask before risky reads.** A read command that Auto would ask about, such as one reading an agent's or gh's login files, SSH keys or `.env` files, now asks in a read-only session of those agents too, as it already did for Claude. Plain reads in the worktree run as before.
