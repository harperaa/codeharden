---
section: security
---

- **Protected paths are compared the way the file system compares them.** The checks that keep agents out of the app's own home now treat paths as macOS and Windows do: a folder written in another case, or with an accented letter composed another way, is the same folder. A path that leads through a link already on disk is judged where it leads, and a command that works in another folder (`env -C`, `sudo -D`, `tar -C`, `git -C`, `make -C`, `go -C`, `jar -C`, `pnpm --dir`, `npm --prefix`, `yarn --cwd`, `uv --directory`) has its paths read from there. What is found on disk is looked up again for every check, never in a way that can hold up the app, and a path or command too involved to follow asks. These checks only ask more often; nothing that asked before is let through.
