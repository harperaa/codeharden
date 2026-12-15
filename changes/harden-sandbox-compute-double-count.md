---
section: fixed
---

- **A cloud sandbox's run is counted once.** On Vercel, a run's live estimate stayed in the compute ledger next to the finished run that replaced it, because Vercel stamps the run's start slightly differently in the two places, so a session's compute counted the run twice and the monthly spending cap kept counting it as a run still going. The finished run now replaces the live estimate it covers. A woken sandbox's live estimate also no longer takes the CPU time and data transfer of its earlier runs, which Vercel reports as totals over all runs.
