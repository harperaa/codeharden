---
section: fixed
---

- **The desktop app can prepare and run Vercel sandboxes.** It now carries the runner bundle a sandbox's runner image is made from, the same files as the npm package, so **Prepare now** and a session's first start no longer fail with "This build has no runner bundle … (run `pnpm build` first)". The **Runner image** row says which build serves the page (the npm package, the desktop app or a development checkout, with its version), and a build without the bundle says why on that row, with **Prepare** off, instead of failing after the press.
