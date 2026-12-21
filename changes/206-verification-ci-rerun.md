---
section: added
---

- **Verification re-runs CI's failed jobs once per head.** When CI fails on a pull request of the project's own sessions, verification mode re-runs the failed GitHub Actions jobs once, through GitHub's "re-run failed jobs", before it counts the failure. A pass on that re-run is recorded as flaky with the job names, counted in the Verification page's flaky rate and named in the commit status ("Verified; 1 flaky CI job recorded"); a second failure is a failure.
