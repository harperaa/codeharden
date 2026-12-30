---
section: security
---

- **Agent CLI updates wait 48 hours.** When Settings › Updates offers a newer Claude Code, Codex or OpenCode, CodeHarden offers only a release that has been public on npm for at least 48 hours. It installs it without npm's install scripts when the release declares none of its own. It runs only a command that names that release; a tool's own updater that picks a release itself is left to you, in a terminal.
