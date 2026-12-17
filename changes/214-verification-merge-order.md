---
section: added
---

- **A merge order for verified pull requests.** The Verification page lists each project's open pull requests that passed verification on their current head in an order that avoids predicted clashes: those that share nothing first, then pull requests that change the same file or the same kind of clash-prone file (dependency files, database migrations) one after the other, the older first, with "merge #a first; #b will then need bringing up to date". It is advice for the person merging; nothing merges by itself.
