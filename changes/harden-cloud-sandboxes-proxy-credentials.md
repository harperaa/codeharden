---
section: added
---

- **The GitHub token never enters a Vercel sandbox.** For each clone, fetch or push in a Vercel sandbox, git there gets a one-off random placeholder; a rule laid over the sandbox's network policy at Vercel swaps it for the real token, only on github.com, only for that repository's git requests, and only while the operation runs. The rule is removed afterwards and checked gone by a request from inside the sandbox; if that can't be confirmed, the sandbox is stopped and the session's timeline says why.
- **API keys can be delivered at the provider's proxy.** On Settings › Sandboxes each provider's API key can go "Over the link" (into the sandbox runner's memory, as before) or "At the provider's proxy": the sandbox then holds only a placeholder, and the key is stored in the sandbox's network policy at Vercel while the sandbox exists. Offered for Claude Code's, Codex's and OpenCode's API keys, which a live check confirmed work through Vercel's proxy; a subscription token always goes over the link. Switching applies to running sandboxes at once.
- **Network edits reach running sandboxes.** A changed extra-hosts list or "Open internet" on a Vercel backend (or a project's network override) now applies to its running sandboxes straight away and to its stopped ones' next run; a stricter list that can't be applied stops the sandbox rather than leave it wider.
- **Runner log on the Sandboxes page.** A running Vercel sandbox's row has a Log button showing its runner's own output, read on demand, with secrets redacted and only the newest lines kept.
