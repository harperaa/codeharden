---
section: fixed
---

- **Verification no longer waits on CI checks that only run for some pull requests.** A project's CI check list now comes from the default branch's required status checks when it has any. Otherwise it lists only the checks that reported on every recently merged pull request, so a path-filtered workflow is no longer required on every pull request and no longer sends every run to you. A list the app filled earlier is filled again on its own; a list you set is left as it is.
