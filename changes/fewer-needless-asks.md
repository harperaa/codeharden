---
section: changed
---

- **Fewer approvals at Full.** Full no longer asks about a place only known when the command runs (`rm -rf "$OUT"`, `cd "$DIR" && make`) unless the command also points at your home folder, a sign-in or CodeHarden's home. It no longer asks about writing in the system temp folders, deleting a release or anything else inside a GitHub repository, or an inline script that only mentions a path outside the worktree. Auto still asks about these. Deleting or archiving a whole GitHub repository, and writing or deleting outside the worktree, ask as before.
- **`sed -i ''` is read the way macOS reads it.** The expression after it (`sed -i '' '/x/d' file`) is no longer taken for a file, so editing a file in the worktree doesn't ask.
- **Output to a standard stream never asks.** `git diff --output=/dev/stdout`, `tee /dev/stderr` and `> /dev/fd/2` write no file, so they run at every level. Any other path in `/dev` asks as before, and every file `tee` names is checked.
- **Files that hold a sign-in are refused instead of asked about.** An agent that reads or changes an agent CLI's login, or changes your own sign-in files (`~/.npmrc`, `~/.netrc`, keys in `~/.ssh`), is turned down at every permission level with a message to run the tool itself. Nobody is asked, so an unwatched session goes on.
- **An agent saves a project's vision without another question** when you asked for it and the text keeps every protected area. A vision that takes away or narrows one still waits for your yes.
- **A session continued on another place keeps who started it.** Work the factory, a project manager or an automation started keeps its limits after **Continue on …**: it runs at Full at most. Your own Unrestricted session continues at Full, and the dialog says so.
