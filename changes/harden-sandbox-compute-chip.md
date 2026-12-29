---
section: changed
---

- **A sandbox session's header shows its compute cost apart from its tokens.** The place chip now reads, for example, `Vercel Sandbox · iad1 · ≈ $0.012 compute so far` while the sandbox runs and `≈ $0.012 compute` once it has stopped or been removed, and its tooltip says the figure is an estimate from run time, CPU and memory at list prices, what it includes (data transfer, the kept disk's snapshot storage) and that model tokens are counted in the usage chip beside it. The compute figure used to be only in the tooltip, which left the token chip's figure looking like the session's compute.
- **The Usage page's "Compute in sandboxes" names runner images.** The runs that prepare the runner image and its snapshot storage are lines of their own, "Runner image: preparing" and "Runner image: storage (iad1)", under their own heading after the sessions, instead of builder sandbox names among the sessions. Each line's figure says how much of it is data transfer and snapshot storage.
