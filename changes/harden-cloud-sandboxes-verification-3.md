---
section: security
---

- **Sandbox runners can no longer change turns and items that have finished.** A session's finished turns, their messages, tool calls, approvals and usage stay as they were recorded; what is still running (a turn, a background subagent's card, a later and higher usage report) goes through as before. Sessions on this computer are unchanged.
- **A kept sandbox stays stopped when something else is starting for the same session.** No view, terminal or answer wakes an archived or handed-off session's sandbox, whatever else is under way for it.
- **The composer says why it takes nothing** for a sandbox session while a holds record can't be read, and for an archived session whose cloud sandbox is kept (unarchive it to continue); the browser panel of a stopped or kept sandbox says why too, instead of a connection error.
