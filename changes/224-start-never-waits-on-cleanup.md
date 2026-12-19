---
section: fixed
---

- **New sessions no longer hang in "starting" when the workspaces are large or over their storage budget.** Every start measured every worktree folder again before making its worktree, and on a home with millions of files (installed dependencies in each worktree) that took minutes, one start after another. A start now uses the last measured total and never waits for a measurement: one measurement runs in the background at a time, a new worktree is measured on its own, and a hard-linked file counts once. A start still waits for a worktree cleanup that makes room, for at most 20 seconds.
- **A storage budget you never set no longer stops new sessions.** An install past the default 20 GiB budget kept refusing every start. Until you set a budget in Settings → Storage & runners, being over it only warns; once you set one, it is enforced.
- **Sessions waiting for storage say so.** A start refused for disk space or the budget shows its reason on the session, raises one inbox item (the total against the budget, how many sessions wait, and what to do), and shows a banner in Settings → Storage & runners with the total, the waiting sessions and a link to the budget. The item clears once starts work again.
- **"Retry waiting sessions"** in Settings → Storage & runners starts waiting sessions at once, and launches again sessions a server restart left in "starting", with the first message they were started with (never again once a turn had it); the server also does that second part once when it starts.
- **The Storage page lists workspaces at once.** Rows and their release state show without waiting for sizes, sizes fill in as they are measured, and the header shows the last measured total and when it was measured.
