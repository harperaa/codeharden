---
section: changed
---

- **A command for another computer isn't judged by the folders it names there.** `ssh host tar -x -C /srv/app` and `ssh host git -C /srv/app pull` no longer ask as if that folder were on this computer. ssh's own options, redirects, pipes and what your shell runs first are judged as before, and so is the whole command when the destination is this computer (`localhost`, `127.0.0.1`, its own name) or isn't written out.
