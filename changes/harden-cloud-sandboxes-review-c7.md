---
section: fixed
---

- **Sandbox spending now counts snapshot storage.** Each stopped Vercel sandbox's saved disk and each region's runner image are booked once a day at the size Vercel reports (or the disk's full size when it doesn't say), so the monthly cap and budgets include them. Preparing the runner image books its builder's run too, and can only be started from the computer running the app. On an Enterprise team, data transfer is priced at the region's rate.
- **Vercel sandboxes are steadier.** A message with a non-ASCII character that fell on a 1 MiB boundary no longer arrives garbled. A sandbox whose creation outlived its deadline is removed instead of left running. No call wakes a stopped sandbox by itself. A new link waits until the old one is gone. Commits made in a Vercel sandbox carry your own git name and email.
- **Only sandboxes this install made are counted, stopped or billed to it**, even if someone else labels theirs with its id.
- **The Sandboxes page says what sandboxes don't protect against**: data can still leave through the hosts a restricted network allows, the GitHub token is exposed while a git operation runs, anyone with access to your Vercel team is inside the boundary. The network setting and the "Runs on" picker no longer suggest otherwise.
