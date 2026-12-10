---
section: fixed
---

- **A public preview link refuses an address that carries a password.** The origin a sandbox provider gave for a link was refused when it named a user, but not when it carried only a password (`https://:secret@…`); both are refused now. The preview's linked port is also no longer read as port 0 for an address that names no port.
