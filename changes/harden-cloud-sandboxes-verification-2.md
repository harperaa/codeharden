---
section: security
---

- **Viewing a kept sandbox no longer starts it.** Opening the Files tab, a terminal, the browser panel or a dev preview, or sending a message, on an archived or handed-off session leaves its kept sandbox stopped, and the session says so: *"This session's sandbox is kept, stopped …"*, with how to delete it or continue the work elsewhere. Only Delete, by the archive rule, starts it for a moment to check its clone.
- **A security hold survives a holds file that can't be written.** A hold raised then goes to a second record beside the file and is merged back once the file reads again, so fixing the file's permission and restarting keeps it; if neither can be written, every sandbox session stays held until a repair. Repair reads the file again first and keeps one that reads now. A damaged entry in the record of owed ref checks now holds every sandbox session instead of a session that doesn't exist.
- **A session that continues elsewhere, is being handed over, or is held by a security notice has its composer disabled**, with the reason and, for a handed-off one, a link to where it continues.
