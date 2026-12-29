---
section: added
---

- **Vercel Sandbox runs sessions in the cloud.** Settings › Sandboxes has a Vercel Sandbox backend, off until you turn it on: give it an access token, your team ID and a project ID (kept in the OS keychain, used only by this computer's server), test the connection (it reads your plan and its run cap), choose a region and a size, and prepare the runner image with its progress shown. A session started there runs the whole runner in a persistent sandbox on your team; it stops after 5 minutes without anything to do, keeping its disk, and resumes on your next message. What each run uses is booked in the compute ledger at the region's price, against the backend's monthly cap.
- **Sandboxes reach only what they need.** Outbound network is restricted by default to GitHub, the public package registries and the session's own agent's API, plus hosts you add; "Open internet" is a switch per backend and per project. Agents in a restricted sandbox are told so, and ask for a host instead of retrying.
