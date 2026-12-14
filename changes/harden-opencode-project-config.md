---
section: changed
---

- **OpenCode doesn't use a project's own config in this fork for now, held for review by the owner.** The model pickers show OpenCode's usual models for every project, made from your own OpenCode config, and an OpenCode session gets no `opencode.json` or `.opencode/opencode.json` from the project's folder; it still reads the ones git tracks in its worktree, as OpenCode does itself.
