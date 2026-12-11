---
section: fixed
---

- Verification starts the alert run again when GitHub lowers a code scanning alert and then raises it back to high or critical, and no longer reports an alert raised to high again on every pass.
- A high code scanning alert that GitHub lowers before its alert run starts is now listed for a person and reported, instead of staying open with nobody told.
- An alert GitHub reopens after a fix round carried it now starts its alert run, because the reopened alert is no longer counted as one the round carried.
- A failed run's report now names the alerts from an earlier head that failed its security check.
- A run's report is still sent when listing a finding for a person fails, and a report still owed when a pull request closes or merges is sent once a project manager can be told.
- A run no longer fails its step on unreadable code scanning alerts after a person unconfirms the last outside tool, and the confirmed tools are read again after GitHub answers before an alert run starts.
