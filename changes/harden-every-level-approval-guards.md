---
section: security
---

- **Approvals are narrower around the home folder and agent CLI sign-ins.** A write, delete or command outside the worktree in a folder that holds the home folder, CodeHarden's home or an agent CLI's sign-in folder, and one whose location is only known when it runs, now asks at every permission level and is ranked above an ordinary change outside the worktree. One that reaches CodeHarden's home is refused at every permission level. Commands that stay in the worktree run as before.
