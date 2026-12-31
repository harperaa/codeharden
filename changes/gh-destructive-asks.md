---
section: security
---

- **GitHub CLI commands that take a whole repository away ask at every level, Full included.** `gh repo delete`, `gh repo archive` and a `gh api` DELETE, PATCH or PUT of a repository itself now wait for approval. Deleting something in a repository (`gh release delete`, `gh release delete-asset`, other `gh api` DELETE requests) asks at Auto. Other `gh` commands are judged as before.
