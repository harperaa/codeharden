---
section: security
---

- **File editors check where a path really leads.** The config file editor, the agent configuration files and the files their memory files reference, and the factory's vision file are now checked by their resolved path, links followed, as well as by the path as written: a path must stay inside its folder and outside the repository's `.git` folder, whatever case or Windows form its name is written in. A vision file that is a link is refused, and a memory file whose real path leaves its folder is no longer scanned for references.
