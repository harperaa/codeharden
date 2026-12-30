---
section: security
---

- **Antigravity CLI starts off, and a repository's own agent config needs your yes.** Settings › General › Agent CLIs has two switches, both off: "Antigravity CLI", without which no session starts on it, and "Use a repository's own agent config". With the second off, a session doesn't start in a workspace that has `.agents/settings.json`, `.agents/hooks.json` or `.agents/mcp_config.json`, which can change an agent CLI's permissions, run hooks and start MCP servers; the message names the files it found. Only the computer running CodeHarden can change either switch.
