---
section: added
---

- **Verification keeps verified pull requests mergeable.** With verification mode on, each merge into the default branch makes CodeHarden read whether the project's other verified pull requests still merge cleanly. One that now conflicts gets an update: its session is asked to merge the default branch in and resolve the conflicts (never to rebase or force-push), with no fix round used, and the new head is verified again in full; the earlier pass never counts for it. One that only fell behind is left alone. When two updates for the same merge leave it conflicting, a person is asked, with an inbox item and one message to the project manager.
