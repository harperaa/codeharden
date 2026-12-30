---
section: fixed
---

- **A pull request with conflicts no longer asks you first.** When a conflict keeps CI from running, verification says "Conflicts with …, so CI can't run" and tells the session that opened the pull request, or the project manager when that session can't work. You are asked only when nobody can be told, the fix rounds are used up, or the conflict still stands after two hours.
- **"Verification needs you" items about an older commit resolve by themselves** once a newer commit is pushed. The new commit still needs its own verification.
