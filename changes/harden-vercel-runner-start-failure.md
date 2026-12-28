---
section: fixed
---

- **Vercel sandboxes: a session whose runner starts a moment after its first link connects.** On Vercel the runner starts in the background, so the first link can arrive before the runner listens and end at once. Opening the next link no longer tries to end a link that has already ended, which Vercel may refuse; that refusal used to block every later link until the start gave up with "The runner in … did not answer within 120 s".
- **A sandbox start that fails says why.** The session's failure and its Inbox card now name the step that failed. When the runner doesn't answer, they also give the link's last error and the last lines the runner printed, read before the sandbox is removed. Stored sign-in values, the pieces of a value pasted over two lines and anything that looks like a token are masked. The Sandboxes page's sign-in test reports the same details.
- **A run the provider refused to sign in says so.** When an agent's provider rejects its sign-in, for example an expired or damaged token, the run's Inbox card now starts with "The provider refused the sign-in", followed by the provider's own message.
