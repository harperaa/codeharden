---
section: security
---

- **A kept sandbox no longer runs on.** A sandbox kept because its archived or handed-off session's clone holds unpushed work is stopped within a minute (its disk kept, never deleted by the app), instead of running past the idle stop and the spending cap until the hourly sweep. Settings › Sandboxes lists it as **Kept**, with the reason.
- **A security hold stops the session's sandbox.** The app stops it itself (disk kept) rather than relying on the sandbox's runner, nothing wakes it while held (a viewer, the files panel, a terminal), and the minute tick stops it again if it was started from outside.
- **Damaged records fail closed.** An unreadable record of the ref checks owed after sandbox pushes holds every sandbox session until it is repaired in Settings › Sandboxes › Security holds on the computer running the app; a damaged check holds its own session; a check left open by a restart runs at once. Repairing the holds file keeps the holds raised while it was unreadable. A handoffs file that can't be opened holds every sandbox and archived session read-only, and a review of a held or handed-off session is refused.
- **Continue on … commits each ticked file's bytes as they are on disk.** No repository git filter runs for a handoff; a ticked file the repository filters is refused before anything is committed, and the commit is checked blob by blob. More credential file names (`.env-local`, `env.local`, `.dev.vars`, `kubeconfig`, `client_secret_*.json`, `secrets.toml`, key backups) and look-alike characters in names are flagged.
- **The public link's gate passes nothing after an upgrade request until the preview accepts it** (a `101`); any other answer is relayed alone and the connection closed.
- **The spending cap takes any positive amount in cents.**
