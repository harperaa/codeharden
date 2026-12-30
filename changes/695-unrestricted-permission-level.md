---
section: added
---

- **The Unrestricted permission level is here, after Full.** CodeHarden had left this upstream change out until now. The level skips approvals, writes and commands outside the worktree included, for the session and the subagents it runs, with every provider. What every level guards stays guarded: CodeDen's own home and tokens are refused, and the agent CLIs' logins, the agents' own allow-lists and a write, delete or command whose place is only known when it runs still ask. Read-only roles stay read-only, plan mode still plans and questions still reach you. Only you can choose it, for a session you start: Settings → Permissions, a project's Permissions and the composer's Permissions picker ask for one confirmation, and it shows as a warning wherever it appears. Sessions the factory, a PM, the orchestrator or an automation starts run at Full at most, and no agent can set it. Use it only on a machine or sandbox you can afford to lose.
