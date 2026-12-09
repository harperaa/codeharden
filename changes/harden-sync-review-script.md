---
section: changed
---

- **The upstream-sync reviews leave their mechanical steps to a script.** `scripts/harden/sync-review.sh` answers which sync pull requests need a review (`pending`), what GitHub's records say about one at exactly its head (`facts`: the quarantine helper's answer, the head's shape, protected paths, every check and whether the tests ran, the labels' times and pushes since) and sets the review's label (`label`), refusing a moved head, a verdict that is not the calling review's, and `sync-first-pass` or `sync-approved` while anything stands against it. The shipped first and second review now run it instead of working those steps out by hand; a review made from the older text keeps working, and gets the new steps when you replace its prompt with the shipped file. See "What is enforced, and what is an instruction" in `docs/codeharden-sync-cooldown.md`.
