---
section: added
---

- **Choose where a session runs.** A "Runs on" picker beside the model and permission pickers lists this computer, Docker and each cloud sandbox backend, with a sandbox's region and size, an hourly estimate where the backend gives one and its web access. A place that can't be used now is listed, disabled, with the reason (turned off, not set up, signed out, Docker isn't running, the project isn't on GitHub, the provider has no sign-in for sandboxes) and a link to where it is fixed. A new session starts where the picker says, and the server checks that choice itself; the next new session starts at the project's own setting, else the default from Settings › Sandboxes. The picker also says that your personal agent settings (user memory, skills, MCP servers, hooks) don't come along to a sandbox.
- **Where a running session runs.** In a session, the picker and a chip in its header show where it runs, with its region, the time left in its run and the cost so far when the backend reports them. Choosing another place there sets where the project's new sessions start; the session itself stays where it started.
- **The orchestrator and PMs stay on this computer.** Their chats show "This computer", locked, with the reason, and a request to start one anywhere else is refused.
