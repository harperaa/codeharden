---
section: changed
---

- **Upstream's reading of where the shell is, taken in full.** Commands that name the current folder (`cd "$(pwd)/apps/web"`, `Set-Location (Get-Location)`) run without asking at Auto and Full. Windows device paths (`\\?\C:\…`) are judged like the path they name, and a path with an empty PowerShell value in it (`$null`, `$true`) asks. CodeHarden's own reading of these paths stays beside it and the stricter answer counts, so CodeDen's own home stays refused.
