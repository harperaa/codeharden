---
section: fixed
---

- **The desktop app always ends when you quit it, even if its shutdown hangs.** Quitting arms a separate watchdog that ends the app if it is still running after 50 s. The watchdog used to stand down as soon as the app closed its end of a pipe. Electron closes that pipe partway through quitting, so when the rest of the shutdown then hung, the app stayed running. This was seen with the Intel (x64) build on Apple silicon, which stayed open for 5 minutes after it was asked to quit. Now the watchdog stands down only when the app cancels it (to install an update) or has really exited. On Windows it behaves as before.
