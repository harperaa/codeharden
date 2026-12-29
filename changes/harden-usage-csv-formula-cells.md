---
section: security
---

- **The usage report's CSV export is hardened for spreadsheets.** A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return (a project or model name, for example) is now written with a leading `'`, so a spreadsheet shows it as text instead of evaluating it. Numbers, the cost column included, are unchanged.
