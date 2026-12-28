---
section: fixed
---

- **Verification no longer waits for a CI check that doesn't run for the pull request.** A listed CI check whose workflow is filtered by path or branch, and whose filter this pull request doesn't match, doesn't apply to it, so the run no longer ends at "Needs you" for a check that was never going to report. A check whose filter matches and that never reports still goes to a person, and a filter that can't be read keeps the check required.
- **Merged and closed pull requests no longer keep their verification inbox items.** When a pull request merges or closes, its "Verification of #N needs you" item is resolved and a pending `CodeHarden verification` status is set to `error` ("Not verified: ..."). Items already left open for merged or closed pull requests are cleared once at the next start.
