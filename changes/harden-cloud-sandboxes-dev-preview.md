---
section: added
---

- **Dev previews for sessions in a sandbox.** A session that runs in Docker or a cloud sandbox now has the same Dev preview switch: the sandbox's runner runs the project's confirmed commands in the session's copy of the repository, prepares first, and ends everything it started when the preview stops. The strip and the Dev Servers page say where it runs, and its link opens the session's Browser panel, whose browser runs in the sandbox. The question before commands are stored says "Run these commands in this session's sandbox?" from such a session. Nothing is reachable from outside the sandbox. A running preview keeps a cloud sandbox from being stopped as idle, and a sandbox's stop or rollover ends it with the reason shown; switching it on again wakes the sandbox first.
