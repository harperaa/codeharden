---
section: security
---

- **File editors check where a path really leads.** The config file editor, the agent configuration files and the files their memory files reference, and the factory's vision file are now checked by their resolved path, links followed, as well as by the path as written: a path must stay inside its folder and outside the repository's `.git` folder, whatever case or Windows form its name is written in. A vision file that is a link is refused, and while the vision can't be read the factory treats every path as protected, so every change needs a person until the link is replaced with a plain file; also, a memory file whose real path leaves its folder is no longer scanned for references.
