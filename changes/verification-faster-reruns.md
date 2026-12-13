---
section: changed
---

- Verification mode no longer reviews a pull request from scratch on every new head: a review that passed is reused when what it judged is unchanged (the same head, or a push that only brought the default branch in, with the same review settings, base branch, title and description), and new commits on top of a reviewed head get a review of just those commits, with the earlier verdict and findings, at most twice in a row before a whole review.
- A high or critical code scanning alert after a pass no longer starts a new review when nothing the passed review judged changed since (its diff, review settings, base branch, title and description): its run reuses that review, and CI, the audit, protected paths, size and the alert are still judged on the head, so the alert still fails the security check.
- A head still turns green only after its own CI, audit and stage 0 checks pass; only the review ever comes from an earlier run, and an outside pull request is always reviewed whole.
- After a restart, a running verification uses the verdict its reviewer had already submitted instead of asking for it again, as long as the pull request's diff hasn't changed meanwhile.
