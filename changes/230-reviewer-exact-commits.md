---
section: fixed
---

- Factory and verification reviewers no longer compare a pull request with a stale copy of its base branch. Before a reviewer starts, CodeHarden fetches the base branch and the head into the project's repository, and the review prompt names exact commits (`git diff <merge-base>...<head>`) instead of `origin/<base>`. A failed fetch doesn't hold up the review: it is logged and the local copy is used.
