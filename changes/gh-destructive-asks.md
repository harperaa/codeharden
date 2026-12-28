---
section: security
---

- **GitHub CLI commands that delete or archive ask at every level, Full included.** `gh repo delete`, `gh repo archive`, `gh release delete`, `gh release delete-asset`, any `gh api` DELETE request, and a `gh api` PATCH or PUT of a repository itself now wait for approval. Other `gh` commands are judged as before.
