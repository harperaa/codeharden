---
section: fixed
---

- **A cloud sandbox run's day shares are never negative.** The compute ledger splits a run's CPU time and network bytes over the local days it ran on; a run over three or more days with a small figure could book more than the total before its last day and leave that day a negative share. Each day now gets the rounded running total minus the days before it, so every share is zero or more and they still add up to what the provider reported.
