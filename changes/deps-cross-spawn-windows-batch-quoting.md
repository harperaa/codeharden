---
section: security
---

- **Testing an MCP server on Windows can no longer be tricked into running another command.** The runner starts stdio MCP servers with cross-spawn, now 7.1.2. Before that, an argument passed to a batch file other than an npm shim (such as `npm.cmd` or a globally installed command) could break out of its quotes in `cmd.exe` and run a different command (GHSA-ghv9-86vm-4v8m).
