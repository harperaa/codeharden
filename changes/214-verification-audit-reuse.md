---
section: changed
---

- **Verification reports a known vulnerable dependency sooner.** When a pull request's new head has the same dependency files (lockfiles, manifests, install settings) and audit command as a head whose audit failed in the last 24 hours, the `security` check fails at once, marked as reused from that run, instead of waiting for the audit. The audit still runs on the new head and its result replaces the reused one, so only an audit of the head itself can pass; a passing audit is never reused.
