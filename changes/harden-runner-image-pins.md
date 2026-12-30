---
section: security
---

- **The Docker runner image installs pinned agent CLIs.** When the Docker backend builds its runner image with Claude Code, Codex and OpenCode inside, each is an exact release that had been public on npm for 48 hours when it was chosen, never whatever was published last. A pin change builds the image again.
