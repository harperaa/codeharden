---
section: fixed
---

- **The factory no longer waits on its own verification status.** A pull request whose CI had passed could still sit until the factory stopped with "CI has not finished", because the pending `CodeHarden verification` status counted as running CI. The factory now waits only on the real checks. A failed verification status still blocks the merge.
