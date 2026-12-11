# The Verification page

The Verification page shows, per project, what verification found: how often pull requests pass on their first run, how long and how much it takes to verify one, what fails and why, what is still open, and what went wrong after a merge. Every figure comes from the verification record (`<home>/harden-verification.db`); the page computes nothing that isn't in it.

It is part of [How CodeHarden verifies changes](codeharden-verification.md). [Verification mode](codeharden-verification-mode.md) says how runs start and what one run does; [the verification design](codeharden-verification-design.md) (§3.5) has the reasoning. This page describes phase 3a; the [Roadmap](codeharden-verification.md#roadmap) lists what comes next.

## Opening it

In the sidebar, **Verification** is the row right after **Dashboard**, at the same level. Its badge, styled like Dashboard's, counts the pull requests in verification right now across all projects: each pull request whose latest run is still running (including one waiting on its reviewer or a fix round), counted once. Preflights aren't pull requests and don't count, and there's no badge at 0. It is asked every minute and a few seconds after a pull request or session event. The page loads with its own route (`/dashboard/verification`), never with the app's first load.

At the top, **7d · 30d · 90d** picks the window. Every figure says in its tooltip what it counts and over which window.

## What it shows

**All projects** comes first: the headline figures over every project, and the trend.

- **First pass**: finished pull requests whose first run passed with no fix round.
- **Time to verified**: the median and p90 from a pull request's first run to its passed run.
- **Cost per verified**: the model cost of every run and fix round of the finished pull requests, divided by the verified ones (failures' cost included).
- **Fix rounds**: the mean per finished pull request.
- **Flaky**: CI and local test results marked flaky.
- **Overrides**: accepts, acknowledgements given on a Dashboard merge, and merges before verification passed.
- **Escapes**: problems recorded against verified pull requests merged in the window, out of those merges.
- **The trend**: first pass, time to verified and cost per verified, one point per day. A day on which nothing finished is a gap, never a zero.

Then one block per GitHub project, which folds:

- **Mode**: whether verification mode is on and in effect, and what is open (running, needing you, failed), or how many runs the window had.
- **Open items**: each pull request whose latest run is still running, needs a person, or failed (the last two only while the pull request is open), with its causes and fix rounds. The number opens the pull request's runs: each head, each check with its time, cost, result, cause, and whether it was reused or who decided it. **Open PR** opens it on GitHub; **Accept…** and **Verify** are below.
- **Most failing**: the causes with the most failed checks (one per check per head).
- **Slowest**: p50 and p90 per check, over executed results.
- **Causes**: failures per day for the five most frequent causes.
- **Escapes**: the escapes recorded in the window, and **Record escape…**.
- **Trend**: the project's own first pass, time to verified and cost per verified per day.

Empty, loading and error states are as on the Dashboard. While the record can't be used (missing, unreadable, made by a newer build), the page says why and shows no figures.

## Actions

- **Accept…** records that you accept the latest run's head although it didn't pass, with why. It is an override (`accept`) with the checks that hadn't passed, counted under Overrides; it changes nothing on GitHub and merges nothing. It works only on the computer running the app, like a Dashboard merge: from another device it is refused (403 `this_computer_only`). Only the head the latest run verified can be accepted, and only once that run ended needing a person or failed; a newer head, a running run or a passed one is refused. A second accept of the same head returns the first.
- **Verify** starts the same run a project manager's `verify_pull_request` does: one full run on the pull request's current head, or joins the run already on it. A sync is refused and a factory item is answered with the factory's own checks, as for the PM.
- **Record escape…** records a problem found after a verified pull request merged: the pull request, the check that should have caught it (or "not sure") and what went wrong. It is refused for a pull request that was never verified or isn't merged.

## Facts recorded for the page

Beside what verification mode records, phase 3a adds:

- **Escapes from `regression` issues.** An open issue labelled `regression`, opened by an author the project trusts (the factory's rule: this install's GitHub account or the project's trusted authors), that names a merged pull request with a passed run (`#n` in its title or body) is an escape against it, recorded once per issue and pull request (the check is made again right before it is written, so overlapping reads record it once, and nothing is written into a record started meanwhile). A recorded escape stays when the issue is closed later. Issues by anyone else record nothing. They are read from the synced issues every minute, in every GitHub project, whether verification mode is on or not.
- **The Dashboard's acknowledgements.** A Dashboard merge on which a person ticked acknowledgements (protected or sensitive files, an untrusted author, a large change, no tests) records an `acknowledge` override, when the record knows that pull request. The checks it names are `protected_paths`, `size` and `tests`; an untrusted author has no check and is named in the reason.
- **Accepts and a person's escapes**, from the actions above.

## Routes

All under `/api/harden/dashboard/verification`, behind the app's sign-in:

| Route | What it does |
|---|---|
| `GET /?days=7\|30\|90` | The page (`VerificationPage`); 30 days when not given |
| `GET /active-count` | The sidebar badge (`VerificationActiveCount`, `{ active }`); 0 while the record can't be used |
| `GET /projects/:id/prs/:n` | A pull request's runs, with their checks and fix rounds, its overrides and escapes |
| `POST /projects/:id/prs/:n/verify` | Verify now, as `verify_pull_request` |
| `POST /accept` | Accept a head (this computer only) |
| `POST /escapes` | Record a person's escape |

## Trying it with the mock client

`VITE_CODEDEN_MOCK=1 pnpm --filter @codeden/web dev` shows the page with made-up figures. Add `?verification=empty` to the address for a page with no runs yet, or `?verification=open` for one project with one pull request that needs you.

## Known limits

- The factory's own work (its runs, revise rounds and spot-check problems), process records (approval waits, stops, conflicts, runner restarts), fix-forward escape candidates, the waiting and per-class measures, and the page's Process, Outside review, Waiting and Classes headings are phase 3b.
- Merges are read from the synced pull requests, so a merge older than the sync's window doesn't count towards escapes or finished pull requests.
- A `regression` issue is recorded as an escape only while it is open, and names a pull request only by `#n`. Once recorded, the escape is kept: closing the issue doesn't remove it, and it counts while the pull request's merge is in the window.
- The "All projects" figures use a fix-round limit of 2 for "reached the limit"; each project's block uses its own.
