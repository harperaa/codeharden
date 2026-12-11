---
section: fixed
---

- Verification no longer reports a high code scanning alert to the PM as late, with "no round started for them", when a fix round already carried it.
- A verification run a PM requested that fails without a fix round (for example with verification mode off) now names the outside review tools' findings in its report.
- Code scanning alerts are read even when a pull request's review threads can't be, so an alert after a pass still starts its run; the run's record says which source couldn't be read.
- After a push, GitHub's comparison is read once per commit pair instead of once per outside finding, and a slow comparison no longer holds a verification run.
- A late alert run no longer starts on a pull request that closed or merged while it was being admitted, nor for an alert GitHub fixed or dismissed meanwhile; an alert GitHub raised to high or critical now starts it.
- Late findings of an outside tool unconfirmed while GitHub answered are no longer recorded, and a preflight started during **Start a new record** opens the pull request without asking anything.
- A refused write while reporting outside findings no longer leaves a finding marked reported that nobody was told of.
