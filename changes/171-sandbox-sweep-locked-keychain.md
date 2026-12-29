---
section: fixed
---

- **The server starts on a Linux machine whose keychain can't be read.** Without a Secret Service (a headless server, a container), reading a cloud sandbox backend's sign-in fails with "PermissionDenied", and the orphan sweep that runs at start let that error end the server before it was ready. The sweep now skips that backend and logs why, and the sweep and the hourly storage booking never end the server.
