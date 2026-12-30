---
section: changed
---

- **A dev preview in a sandbox keeps it running only while it is used.** A request through its public link or the session's Browser panel counts; a preview nobody uses lets its sandbox stop after the idle minutes, as any idle sandbox does.
- **Sandbox costs and bookkeeping are more accurate.** Snapshot storage is booked once per sandbox per day instead of once per snapshot, so frequent stops no longer inflate it. A sandbox created after its deadline is removed within a minute. If the app's list of the sandboxes it made can't be read, every sandbox with this install's label is treated as its own (counted and stopped when unused) rather than ignored, and the page says so.
- **Keys at the provider's proxy say what was checked.** For Anthropic's API the page says requests go through the proxy and shows when your first real turn confirmed the key swap; it also says an agent can use a key at the proxy even though it can't read it.
- **The Vercel runner image installs the agent CLIs from a lockfile** with every package's integrity hash, instead of resolving them at preparation.
