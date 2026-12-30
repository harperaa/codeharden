---
section: fixed
---

- **Verification no longer waits silently for a reviewer.** When no provider could take the review, a run showed "Verification running" with no reviewer until the pull request merged. Now `get_verification` says why no reviewer has started, providers are checked again meanwhile, and after 10 minutes a provider that was only being skipped after an earlier failure is tried too. After 30 minutes the review goes to you with the reason. A weekly limit on one model no longer rules out a review on the model that built the change, and a reviewer whose session failed is replaced after 5 minutes instead of an hour.
