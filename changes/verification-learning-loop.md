---
section: added
---

- **Learning loop**: a verification reviewer's lesson from trusted work now reaches the factory's briefs, the system prompt of agent sessions in verification mode and the verification reviewer's brief, a day after it was recorded and only while **Learn from reviews** is on. Each lesson is measured against the failure it came from (reduces, no effect, too early, not measurable) and retired when it has no effect; a person can restore it.
- A cause that keeps coming back in one area is proposed as a code check, a repeated process failure as a process fix, and a lesson that worked for 60 days as a line for the repository's `AGENTS.md`. Code-check and process-fix proposals are written by code from the record's facts only (an `AGENTS.md` proposal carries the trusted reviewer's lesson as the line it proposes), and a person files them as issues or dismisses them; once a merged pull request has closed the filed issue, its lessons leave the briefs.
- The Verification page's project blocks show **Lessons**: each lesson with its effect, the factory's lessons flagged "no effect" with **Forget** (which keeps a copy in the verification record), the proposals, and corrections by cause.
