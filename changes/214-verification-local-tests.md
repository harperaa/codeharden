---
section: added
---

- **Verification can run a project's own tests on each pull request head.** On the Verification page, a project's **Local tests** row confirms a whole-suite command and, optionally, a related-tests command (**Set commands…**, with a Vitest suggestion that only fills the form; on the computer running the app only). They run beside CI as the `local_tests` check, without a shell, in a fresh checkout of the head: on this computer, or in the review session's sandbox for a sandboxed project. A later head runs the related tests first for the changed files, but only the whole suite turns the check green. A failed run is retried once for its failing files, and a pass on the retry is recorded as flaky ("Verified; 1 flaky test recorded"). Nothing reads the commands from the repository, and no agent can set them.
