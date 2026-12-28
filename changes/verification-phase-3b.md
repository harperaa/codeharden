---
section: added
---

- **The factory's work on the Verification page.** The factory's pull requests are read from the app's event log into the verification record: a run per head with its checks, revise rounds as fix rounds, reverts and spot-check problems as escapes, and its lessons. The page compares the factory's first pass, cost and fix rounds with verification's.
- **Where time goes.** New headings show how long runs waited on you, how long from verified to merge, approval waits by kind of command, and process records (stops and resumes, merge conflicts, pushes after a pull request was ready, builder restarts), plus how many preflight failures were fixed before the pull request and how often CI ran on documentation-only pushes.
- **Per change class.** First pass, cost per verified pull request and escapes for docs-only, small, ordinary and sensitive changes.
- **Fix-forward escapes.** A merged pull request whose description says it fixes a verified one becomes a candidate you confirm as an escape or dismiss with a reason, on the computer running the app.
- **Outside review tools from a list.** **Confirm tools…** lists the bots and code scanning tools seen on recent pull requests to tick, and possibly addressed findings can be confirmed from the page.
