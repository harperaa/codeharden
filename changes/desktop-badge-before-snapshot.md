---
section: fixed
---

- **The desktop app's badge no longer clears each time the window loads.** The UI sent a count of 0 before it had loaded its data, which removed the count the app had already set from the server until the data arrived. It now sends nothing until then. On macOS the dock badge also needs notifications allowed for CodeHarden (System Settings > Notifications > CodeHarden > Badge application icon); the desktop guide says so.
