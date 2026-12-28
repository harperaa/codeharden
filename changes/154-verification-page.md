---
section: added
---

- **Verification page**: a new page under Dashboard in the sidebar shows, per project, what verification found: first pass, time and cost to verify, fix rounds, overrides and escapes over 7, 30 or 90 days with a daily trend, the causes that fail most, the slowest checks, and what is open (running, needing you, failed). A pull request's runs open from its number.
- From the page, **Accept…** records that you accept a head that didn't pass (only on the computer running the app), **Verify** starts the same run a project manager's `verify_pull_request` does, and **Record escape…** records a problem found after a verified pull request merged.
- An open `regression` issue by a trusted author that names a merged, verified pull request is recorded as an escape against it, and acknowledgements given on a Dashboard merge are recorded as overrides.
