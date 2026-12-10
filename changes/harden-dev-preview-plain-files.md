---
section: changed
---

- **Dev preview's offered settings read only plain files.** A project's `package.json` is read for the suggested dev command only when it is a regular file of at most 1 MiB, and a lockfile counts only when it is a regular file; a link in their place now counts as missing.
