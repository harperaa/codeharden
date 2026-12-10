---
section: fixed
---

- **Read-only sessions can run read commands with a quoted `|` or `;` in them.** A project manager, the orchestrator or a read-only agent was refused plain commands such as `gh pr list --jq ".[] | .number"`, because the quoted filter was cut at its `|`. An operator inside quotes is now left alone where every shell that may run the command reads those quotes the same way: double quotes everywhere, and single quotes too in Claude's Bash and PowerShell tools (not where cmd may be the shell). A quoted argument with an operator and an escaped or doubled quote, a backslash or `$` inside is refused with a message that says how to write it instead. Operators outside quotes, substitutions, redirects and variables are refused as before.
- **A jq filter such as `[.a, .commits[-1].b]` is no longer taken for a path into CodeDen's home.** A wildcard range written backwards (`[-1` reads as one) made the whole word count as reaching everywhere, so read-only sessions were refused it as touching CodeDen's own files. Such a range now stands for any one character, and the word is judged by where it can actually lead.
