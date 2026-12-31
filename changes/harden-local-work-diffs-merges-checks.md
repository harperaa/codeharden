---
section: changed
---

- **Projects without GitHub: diffs, merges and checks.** An approval follows the change that was reviewed. A local merge, and undoing one, keeps files git ignores in your folder and names the ones in its way. Checks come from the project's base branch, so commit `.codeden/project.json` there, and a failed check stays failed until a new run on the same commit passes. While that file isn't valid on the base branch, or has a misspelled key and no checks, the factory waits and says so; you can still merge. The factory's reviewer compares a change with the project's own base branch, so its diff shows that change only. On another device, a line saying where to merge, close or undo such a change stands in place of the buttons.
