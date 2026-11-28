---
section: security
---

- **Upstream changes now have one 48-hour wait, before they are processed, and code enforces it at the merge and the release.** Until now there were two waits: no upstream commit was fetched or run until it had been public on upstream's branch for 48 hours (kept by the two review automations only), and an approved sync then waited another 48 hours before it was merged. Now the first wait is the only one, and the sync workflow and the release script enforce it from GitHub's own record of when each upstream commit arrived on upstream's branch: an approved sync is merged at the workflow's next daily run only when its upstream commit has been there for 48 hours, and `scripts/harden/release.sh` refuses a release that contains a sync merged sooner or without an approval, unless you waived it. An upstream change now reaches a release about three days after it was pushed instead of about five.
  - The second review's `sync-approved` is the last gate: nothing waits after it. Add `sync-hold` before the next run to stop a merge.
  - The mirror branch now moves only to the newest upstream commit out of quarantine, fetched by its id, so this repository no longer holds upstream's newest commits.
  - The pull request status is now called **Sync quarantine** and the waiver workflow **Waive sync quarantine**; a waiver still needs your approval in the `sync-waiver` environment, for one upstream commit at one head.
  - **Your two review automations keep their old text** until you replace each one's prompt with the shipped file's (or delete it and import the file): the old second review tells you an approved sync merges 48 hours later. See "The two review automations" in `docs/codeharden-sync-cooldown.md`.
