---
section: fixed
---

- Verification no longer reports a high code scanning alert to the PM as late, with "no round started for them", when a fix round already carried it.
- A verification run a PM requested that fails without a fix round (for example with verification mode off) now names the outside review tools' findings in its report.
- Code scanning alerts are read even when a pull request's review threads can't be, so an alert after a pass still starts its run; the run's record says which source couldn't be read.
- After a push, GitHub's comparison is read once per commit pair instead of once per outside finding.
