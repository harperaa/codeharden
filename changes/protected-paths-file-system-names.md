---
section: security
---

- **Protected paths are compared the way the file system compares them.** The checks that keep agents out of the app's own home now treat paths as macOS and Windows do: a folder written in another case, or with an accented letter composed another way, is the same folder. A path that leads through a link already on disk is judged where it leads, and a command that starts in another folder (`env -C`, `sudo -D`, or `tar`'s `-C`) has its paths read from there. These checks only ask more often; nothing that asked before is let through.
