---
section: added
---

- **A pull request over the size limit can be allowed.** A project manager or the orchestrator can do it with `allow_large_pull_request`, and you can with **Allow size…** on the Verification page. It takes a reason, works for a pull request or for a session whose pull request was stopped before it opened, and covers up to 20% more than the size at the time. Verification shows who allowed it and why, and goes on with the review. It covers size only: CI, the review, tests and protected areas still count.
- **An oversized pull request asks the project manager first.** It no longer goes to your inbox. You are asked only when the project has no project manager to tell, when something else needs you too, or when the pull request is the project manager's own.
