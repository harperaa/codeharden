# The Verification page

The Verification page shows, per project, what verification found: how often pull requests pass on their first run, how long and how much it takes to verify one, what fails and why, what is still open, and what went wrong after a merge. Every figure comes from the verification record (`<home>/harden-verification.db`); the page computes nothing that isn't in it.

It is part of [How CodeHarden verifies changes](codeharden-verification.md). [Verification mode](codeharden-verification-mode.md) says how runs start and what one run does; [the verification design](codeharden-verification-design.md) (§3.5) has the reasoning. This page describes phases 3a and 3b; the [Roadmap](codeharden-verification.md#roadmap) lists what comes next.

## Opening it

In the sidebar, **Verification** is the row right after **Dashboard**, at the same level. Its badge, styled like Dashboard's, counts the pull requests in verification right now across all projects: each pull request whose latest run is still running (including one waiting on its reviewer or a fix round), counted once. The project's [releases and upstream syncs](#releases-nightly-runs-and-syncs) that are under way count too, while verification is in effect. Preflights aren't pull requests and don't count, and there's no badge at 0. It is asked every minute and a few seconds after a pull request or session event. The page loads with its own route (`/dashboard/verification`), never with the app's first load.

At the very top, **The six rules** shows a card for each rule of [How CodeHarden verifies changes](codeharden-verification.md): its number, an icon and its title, worded as the doc's headings (a test holds the cards to them). Rule 01, Done means proven, goes to **All projects** below when that section is shown. Every other card, and rule 01 while there's nothing to show yet, opens the rule's section of the doc. The cards wrap on a narrow screen.

Below it, **7d · 30d · 90d** picks the window. Every figure says in its tooltip what it counts and over which window.

![The Verification page with sample projects: the six rules as cards on top, the 7, 30 and 90 day windows, All projects with its figures and trends, Shared with a lesson offered for all projects and a global lesson per project, and a line per project with its mode and runs](images/harden/verification-page.png)

## What it shows

**All projects** comes first: the headline figures over every project, the trend, and **Shared** (phase 6, [The learning loop](codeharden-verification-learning.md#across-projects-phase-6)): lessons offered for all projects with **Use in all projects…** (you read and may edit the text, then **Confirm**), each global lesson with where it is in briefs, retired or not carried now and what it did there, with **Retire** / **Restore** per project and **Withdraw**, and each shared check with "adopted by N projects, improved in M". Shared shows only when there is something in it.

- **First pass**: finished pull requests whose first run passed with no fix round.
- **Time to verified**: the median and p90 from a pull request's first run to its passed run.
- **Cost per verified**: the model cost of every run and fix round of the finished pull requests, divided by the verified ones (failures' cost included).
- **Fix rounds**: the mean per finished pull request.
- **Flaky**: CI and local test results marked flaky.
- **Overrides**: accepts, acknowledgements given on a Dashboard merge, and merges before verification passed.
- **Escapes**: problems recorded against verified pull requests merged in the window, out of those merges.
- **The trend**: first pass, time to verified and cost per verified, one point per day. A day on which nothing finished is a gap, never a zero.
- **Waiting on you**: the median time a run that needed a person waited for what ended the wait (a new run, an accept or the merge).
- **Approvals**: the time agents of pull requests the record knows waited on approvals.
- **Caught before PR**: of the preflights that failed, the share whose pull request opened without that failure.
- **CI on docs-only pushes**: of the heads CI ran on, the share whose push changed documentation only, with the CI time they took.
- **Factory vs verification**: first pass of the factory's pull requests and of verification's, side by side (the tooltip has cost and fix rounds).

A rate whose denominator is 0 shows "–", never 0%.

Then one block per GitHub project, which folds. Blocks start folded; the page remembers, per browser, which ones you opened or folded, and **Collapse all** / **Expand all** in the header fold or open every one. A project's line always shows its summary. First comes how many are in verification right now: the pull requests whose latest run started and hasn't ended, waiting on its reviewer or in a fix round included, each counted once, and the releases and upstream syncs under way. Preflights and the factory's runs aren't counted. It is the sidebar badge's count, for that project alone. What needs you includes releases that failed or are partly published and syncs waiting for the owner; failed includes syncs with a failed check. The pull request figures (runs, first pass, cost per verified and the rest) count pull requests only, as they always have. Then come the window's runs, first pass, what needs you, failed items, findings and fix-forward candidates to decide, and escapes. Zeros are left out after the first, and failures are in red. In verification, needs you, failed and fix-forward candidates are where things stand now. The other figures are over the window. Each figure's tooltip says which. Open, it shows:

- **Mode**: whether verification mode is on and in effect.
- **Open items**: each pull request whose latest run is still running, needs a person, failed, or ended [not verified](codeharden-verification-mode.md#not-verified-nothing-could-judge-it) (all but the first only while the pull request is open), with its causes and fix rounds, or why it couldn't be verified. A folded block counts the last kind on its own, never as needing you. The number opens the pull request's runs: each head, each check with its time, cost, result, cause, and whether it was reused or who decided it. **Open PR** opens it on GitHub; **Accept…** and **Verify** are below.
- **PR checks**, **Releases**, **Nightly tests** and **Upstream syncs**: what is followed on GitHub ([below](#releases-nightly-runs-and-syncs)).
- **Most failing**: the causes with the most failed checks (one per check per head).
- **Slowest**: p50 and p90 per check, over executed results.
- **Causes**: failures per day for the five most frequent causes.
- **Escapes**: the escapes recorded in the window, and **Record escape…**.
- **Waiting**: waiting on you (median and count), verified to merge (median), and approvals in all, with the approvals split by the kind of command (compound, network, git, package manager, other).
- **Process**: the process records ended in the window, by cause, most time lost first: approval waits, stops and resumes, merge conflicts, pushes after a pull request was ready, builder restarts. Beside them, caught before PR and CI on docs-only pushes for the project.
- **Classes**: per change class (docs only, small, ordinary, sensitive; a pull request's class is its latest run's): finished pull requests, first pass, cost per verified and escapes per verified merge. Only pull requests verification ran on; the factory's have no class.
- **Reviewer**: the reviewer each class gets (a model and an effort, or the factory's), with **Set reviewers…** to change the docs only, small and ordinary ones; sensitive always shows the factory's ([The reviewer per change class](codeharden-verification-mode.md#the-reviewer-per-change-class)). Saved only on the computer running the app.
- **Local tests**: the confirmed local test commands, or "off", with **Set commands…** to confirm the whole-suite and related-tests commands (**Fill in the Vitest suggestion** only fills the form; **Confirm** stores them, **Turn off** clears them) ([Local tests](codeharden-verification-mode.md#local-tests)). Confirmed only on the computer running the app.
- **Factory vs verification**: first pass, cost per verified and mean fix rounds of the factory's pull requests and of verification's. When a factory item has a pull request whose head isn't known yet, the count is shown: it has no run until the head is known.
- **Outside review**: the tools confirmed for the project and **Confirm tools…**, then per confirmed tool its findings (open, addressed, possibly addressed, dismissed), and the findings a later head possibly addressed, each with **Confirm addressed**.
- **Merge order** (phase 4b): the project's open pull requests verified on their current head (their latest run passed on exactly that head), in the order that avoids predicted clashes. Those that share nothing come first, marked "any time". Two that change the same file, or share a clash group (dependency files, database migrations: where changes Git merges cleanly can still break each other), are listed one after the other, the older (lower number) first: the earlier one reads "before #b" and the later one "merge #a first; #b will then need bringing up to date", with the file or group they share. A pull request whose files weren't read from GitHub yet, or that changes more files than GitHub lists, comes last as "files not read yet". It is advice for the person merging: nothing merges by itself, and a pull request pushed since its run passed leaves the list until its new head passes. Each verified head's files are read from GitHub once, by the service's pass, and kept in memory.
- **Fix-forward**: candidates (see below), each with **Confirm…** and **Dismiss…**.
- **Lessons**: the project's lessons with their effect, the factory's lessons flagged "no effect", proposals with **File issue** and **Dismiss…**, the **proposed checks from other projects** (each marked "from <project>", with the proposal to read as data, this project's decision once recorded, and **Adopt…** with this project's issue number or **Decline…** with a reason), and corrections by cause ([The learning loop](codeharden-verification-learning.md), which also lists its routes).
- **Trend**: the project's own first pass, time to verified and cost per verified per day.

A pull request's runs (opened from its number) start with [every check on its head](#every-check-on-a-head), and also show the factory's runs with their stage (their check times are approximate, marked ≈: the factory records when a check was decided, not when it started), and **Before the pull request**: the preflights of the session that opened it, with what failed.

When some events of the factory's log couldn't be read, a line at the top says how many were skipped.

Empty, loading and error states are as on the Dashboard. While the record can't be used (missing, unreadable, made by a newer build), the page says why and shows no figures.

## Releases, nightly runs and syncs

Beside its own runs, the page follows what GitHub reports. GitHub is the source of truth: these rows are what it said, never a judgement of verification's own. Following only reads. It never starts, re-runs, merges, approves or publishes anything.

It works for each GitHub project where verification is in effect. Releases and nightly runs are followed only for the app's own repository, whose workflows and npm package the app knows; every project gets its pull requests' checks and its syncs. When verification isn't in effect, nothing is followed: the block says so and shows what was last read, and none of it counts as running.

### Every check on a head

For a pull request, a sync and a release alike, the list is what GitHub reports on the commit: every check run and commit status, whatever it is called. A check added later appears by itself. **PR checks** has a line per open pull request, and per one that ended in the window, with how many checks stand where; its number opens the list. An open one also says **CI passed** once every CI check the project lists or requires has passed, or that one it needs hasn't. That answer is the one the Dashboard's merge rule uses, so the two can't disagree. It is asked for once everything on the head has finished, within about half a minute. Each check has its state, its time, a link to its job and the attempt when it was re-run. Only **passed** is a pass.

| State | Meaning |
|---|---|
| passed, failed, cancelled | As GitHub reports it; the newest report of a check stands |
| queued, waiting, running | Under way; waiting means an approval on GitHub |
| skipped | It didn't run, with why: the pull request is a draft, only documentation changed, a path or branch filter leaves it out, it runs only for pull requests into the default branch, it runs on pull requests and this was a push, or a job before it failed |
| missing | It was expected and never reported, or GitHub couldn't start its workflow |
| not recorded | It may have happened, but GitHub has no record of it (a check made in a terminal) |

What is expected comes from the workflow files at that very commit, and from the project's confirmed CI check names. A filter that can't be read with certainty says nothing, so a check is never called missing on a guess, and a new head gets five minutes before anything is. GitHub reports a job only once the jobs it waits for have ended, so while its workflow runs, such a job is queued, not missing. When GitHub doesn't give the workflow files, a row says so and the list isn't final: it is read again. A single file that can't be read, or is over the size limits, is listed as missing with that reason, never passed over. Files that take too long to read are given up for that commit: a "Workflow files" row says so, and the list never counts as final. For a pull request from another repository, or whose author isn't trusted, the files of its base branch are read instead of its own; when it changes workflow files, the same row says that a check only its own files define shows once it reports. The "Sync quarantine" status counts only from its own workflow. The nightly suites never run on a pull request: they are listed as skipped, with how the last night went. The `CodeHarden verification` status isn't listed: it is this page's own answer.

### Releases

A release is a run of its own kind: its version, tag and commit, who started it and how, and each step with its state, time and job. It is made with `release.sh` and the workflow ["Release CodeHarden"](codeharden-release.md), which publishes npm, the installers and the GitHub release in one run; its steps are read from [its jobs](#which-job-is-which-step). Releases from before that workflow had their npm publish made [from a terminal](codeharden-npm-release.md) and their installers made by "Desktop installers", and are read the same way as before.

| Steps | Read from |
|---|---|
| CI result, CodeQL, package build and packed install | The checks on the release's commit |
| Nightly end-to-end | The newest nightly run on the release's commit or on the code it releases (the commit before it) |
| npm publish, `latest` | The npm registry, which says what is published whoever did it |
| Tarball checks, starts with npx | The jobs "Pack the npm package" and "Verify what was published" ([the job table](#which-job-is-which-step)). The old way, a publish from a terminal: not recorded, because `publish.sh` makes them there |
| Installers per system: build, signing, launch check | The build, signing and packing jobs of "Release CodeHarden" and their steps ([the job table](#which-job-is-which-step)). The old way: the jobs of "Desktop installers" |
| GitHub release with its files | The published release and the files it must hold, and the job that publishes it |

It is **running**, **passed**, **failed at** a named step, **partly published** (npm has it and the installers are missing, or the reverse) or **incomplete**: nothing failed, but a check never reported or was skipped, or a tag was never published. Incomplete isn't a pass and asks nothing of you. Every job of its runs that failed is listed and fails the release, a second one for the same step too. When npm has the version although the job that publishes it failed, both are shown. A running release with a job that waits for an approval says **waits for approval on GitHub**; it is only a label. One side being out counts as partly published when the other's job failed, or when nothing more happened for two hours.

A failed or partly published release shows **needs you** with what to do, until a newer release is out: then its gaps are history, and it says which release replaced it. What to do names the workflow that the release's commit has: "Release CodeHarden" when its file is there, otherwise "Desktop installers", and `publish.sh` for npm.

A dry run is shown as the release's **rehearsal**, with its state and a link: the newest one started for the tag on the default branch. It never changes how the release stands.

A release that passed keeps the nightly run it passed with: a later one on the same commit changes nothing. A release whose tag GitHub no longer lists leaves the page. Below the list, the page says when the releases were last read.

A publish from a terminal leaves its tarball and npx checks **not recorded**: the page doesn't claim them, and they don't keep the release from passing. The same goes for a Windows signature, which the workflow doesn't check, and Linux installers, which aren't signed.

#### Which job is which step

The names GitHub reports are kept as data in one file, `apps/server/src/harden/verification/track/release-jobs.ts`.

For a release made with "Desktop installers", as releases were before "Release CodeHarden":

| Job | Steps |
|---|---|
| build and sign (macos-latest) | macOS installers: build, signing, launch check |
| build and sign (windows-latest) | Windows installers: build, launch check |
| build (ubuntu-latest) | Linux installers: build, launch check |
| Attach to the release and publish it | GitHub release with its files |

For a release made by the workflow "Release CodeHarden", which publishes all of it in one run. Every one of its jobs is required: one that was skipped or never ran leaves the release incomplete, also when npm and GitHub have it.

| Job | Steps |
|---|---|
| Check the release | Release check |
| Wait for the tests of this code | Tests of the released code |
| Unit tests (1/3) to (3/3) | Unit tests, a step for each |
| Pack the npm package | Tarball checks |
| Build (windows-latest), Build (ubuntu-latest) | Windows and Linux installers: build, launch check |
| Build (macos-latest) | macOS installers: build |
| Sign and notarize the macOS app | macOS installers: signing |
| Pack the macOS installers | macOS installers: pack, signature and launch check |
| Check the lists of installers | Lists of installers |
| Publish on npm | npm publish |
| Attach the installers and publish the release | GitHub release with its files |
| Verify what was published | Starts with npx, check of what was published |

Those jobs are asked for only of a release that workflow made: its run then counts alone. When its run stopped and "Desktop installers" made the release instead, only that one counts.

A job the file doesn't name is still listed under its own name, and its failure fails the release. When a required job is renamed, its releases are incomplete until the new name is in the file.

### Nightly runs

**Nightly tests** shows the last run of the nightly end-to-end workflow with its jobs, and the ones before it. A re-run is an attempt of its own in the record; the page shows the newest.

### Upstream syncs

A sync's own rules decide its merge (`scripts/harden/sync-merge.sh`, [The owner's decision](codeharden-sync-cooldown.md)); the page shows where it stands and offers no merge. **Running** means its checks or its reviews are under way. **Needs you**: the review approved it and the quarantine is over, or the review asks the owner to look. An approved sync whose head lacks a check names it there, or says that its CI result isn't known yet. **On hold** is the owner's `sync-hold` label. **Failed** names the checks. The second review's verdict is read from the labels, which don't say who set them.

### Kept in sync

- Every minute the app looks again. A pull request's head is read in full when the app's own GitHub sync saw something about it change, and every five minutes while something is unfinished, so new heads, re-runs, cancelled jobs and merges made elsewhere all arrive.
- Lists are asked with their ETag, and an unchanged one costs no rate limit. Jobs of an attempt that ended are read once. At most eight heads are read per pass, and GitHub and npm are asked at most 60 times a minute, all projects together; who couldn't be read then goes first in the next minute. One pull request or release that can't be read is tried again after a while and doesn't hold up the others. When GitHub says the limit is reached, nothing is asked until it is over. npm's registry is asked at most once a minute, for the app's own package.
- After a restart, or time offline, everything unfinished is read again; until then the page shows the last reading. A head that had settled, and about which the app's sync says nothing new, isn't.
- **The past is filled in.** The first start reads the last eight releases, the last fifteen nightly runs and the last ten syncs that ended, so a release cut before the app was updated is there too.
- The record holds one row per head, per tag and per run and attempt. A reading is recorded once it settled (a release and a nightly run, whenever they changed), and one that says the same as before isn't recorded again.

## Actions

- **Accept…** records that you accept the latest run's head although it didn't pass, with why. It is an override (`accept`) with the checks that hadn't passed, counted under Overrides; it changes nothing on GitHub and merges nothing. It works only on the computer running the app, like a Dashboard merge: from another device it is refused (403 `this_computer_only`). Only the head the latest run verified can be accepted, and only once that run ended needing a person, failed or not verified; a newer head, a running run or a passed one is refused. A second accept of the same head returns the first.
- **Allow size…** (on a pull request whose latest run failed on its size) lets it stay over the size limit, up to 20% more than now, with why. Its verification then starts again by itself. Only the size is settled ([how it works](codeharden-verification-mode.md#a-pull-request-over-the-size-limit)). The project manager is asked first, so you only need this when you want to decide yourself or there is none. It works only on the computer running the app (403 `this_computer_only` from another device). Whoever allowed it, up to which size and why is shown under **Size allowed** in the pull request's runs.
- **Verify** starts the same run a project manager's `verify_pull_request` does: one full run on the pull request's current head, or joins the run already on it. A sync is refused and a factory item is answered with the factory's own checks, as for the PM.
- **Record escape…** records a problem found after a verified pull request merged: the pull request, the check that should have caught it (or "not sure") and what went wrong. It is refused for a pull request that was never verified or isn't merged.
- **Confirm…** on a fix-forward candidate records it as an escape against the pull request it names, with what went wrong and the check that should have caught it. **Dismiss…** keeps it with your reason, counted nowhere. Both work only on the computer running the app (403 `this_computer_only` from another device), and once: a decided candidate is refused (409). The candidate stays in the record as it was; the decision is a record of its own.
- **Confirm tools…** lists the bots and code scanning tools seen on the project's five most recent pull requests the record knows (read when the list opens, kept ten minutes), ticked when already confirmed. Confirming sets the project's outside review tools; it works only on the computer running the app. A tool counts only once confirmed: until then its findings aren't read.
- **Confirm addressed** on a possibly addressed finding records that it was addressed (this computer only).
- **Use in all projects…**, **Retire** / **Restore** / **Withdraw** on a global lesson, and **Adopt…** / **Decline…** on another project's check work only on the computer running the app (403 `this_computer_only` from another device). Their routes are in [The learning loop](codeharden-verification-learning.md#routes).

## Facts recorded for the page

Beside what verification mode records, phase 3a adds:

- **Escapes from `regression` issues.** An open issue labelled `regression`, opened by an author the project trusts (the factory's rule: this install's GitHub account or the project's trusted authors), that names a merged pull request with a passed run (`#n` in its title or body) is an escape against it, recorded once per issue and pull request (the check is made again right before it is written, so overlapping reads record it once, and nothing is written into a record started meanwhile). A recorded escape stays when the issue is closed later. Issues by anyone else record nothing. They are read from the synced issues every minute, in every GitHub project, whether verification mode is on or not.
- **The Dashboard's acknowledgements.** A Dashboard merge on which a person ticked acknowledgements (protected or sensitive files, an untrusted author, a large change, no tests) records an `acknowledge` override, when the record knows that pull request. The checks it names are `protected_paths`, `size` and `tests`; an untrusted author has no check and is named in the reason.
- **Accepts and a person's escapes**, from the actions above.

Phase 3b adds:

- **The factory's work.** Every minute the server reads upstream's event log after where it last stopped (the whole log on the first pass, up to 10,000 events per pass), and records the factory's pull requests with `origin: factory`. It reads the log and never writes it or a factory item. Each batch of 500 events, the place it reached and what it remembers commit together, so a crash rereads a batch rather than skipping or doubling one.
  - A run per head of a factory item's pull request, started at whichever comes later, the item's event or the pull request's head. A new head supersedes the run before it.
  - Its checks as the item records them, once decided (pass, fail, skipped; a pending state is never a row), with the cause read as verification reads it. Their times are approximate and their cost isn't split from the item's.
  - A revise round (the item's attempts rising) is a fix round; it finishes when the next head decides the checks that failed, with those that turned green.
  - The run ends by the item's stage: merged, watching or reverted is passed, or abandoned with a `merged_unverified` override when a check hadn't passed; a stop or a closed pull request is abandoned; escalated, or failed as stuck, needs a person; rejected or failed is failed.
  - A reverted item, and a spot-check where a person found a problem, are escapes against the pull request, once each.
  - The factory's lessons are copied with `origin: factory` (in briefs, or forgotten once the factory removed them); verification's own lesson matching never reads them.
  - An event of a known kind that can't be read is skipped and counted (the line at the top of the page).
- **Process records**, in sessions that own a pull request the record knows (factory builders included): an approval from request to answer, with the kind of command; a session stopped then resumed (with the factory's reason for a stopped builder or reviewer); a pull request from `conflicting` to `mergeable`, and a factory rebuild of a pull request that kept conflicting; a push to a pull request whose run had started (or whose factory checks had all passed) that no fix round brought; a runner restart or a new builder until its next turn. Each says how long was lost.
- **Fix-forward candidates.** A pull request merged in the last seven days whose description says it fixes a merged, verified pull request (`Fixes #n`, `Fixes: #n`, `Fix for #n`), and whose title doesn't start with `Revert`, is a candidate against it. A candidate counts nowhere until a person confirms it; a number that names an issue, or a pull request never verified, is ignored. Each merge is read once.
- **Docs-only pushes.** When a run starts on a new head, the paths the push changed are read from GitHub (beside the other reads, never waited on), and the run records whether all of them were documentation.

## Routes

All under `/api/harden/dashboard/verification`, behind the app's sign-in:

| Route | What it does |
|---|---|
| `GET /?days=7\|30\|90` | The page (`VerificationPage`); 30 days when not given |
| `GET /active-count` | The sidebar badge (`VerificationActiveCount`, `{ active, releases, syncs }`: all together, and how many of them are releases and syncs); 0 while the record can't be used |
| `GET /projects/:id/prs/:n` | A pull request's runs, with their checks and fix rounds, its overrides and escapes |
| `GET /projects/:id/prs/:n/checks` | Every check on the pull request's head (`VerificationPrChecks`), read from GitHub when the last reading is over a minute old |
| `POST /projects/:id/prs/:n/verify` | Verify now, as `verify_pull_request` |
| `POST /projects/:id/prs/:n/allow-size` | Allow the pull request's size, with `reason` (this computer only) |
| `POST /accept` | Accept a head (this computer only) |
| `POST /escapes` | Record a person's escape |
| `POST /escapes/:id/decide` | Confirm or dismiss a fix-forward candidate (`VerificationEscapeDecision`; this computer only) |
| `GET /projects/:id/outside-tools` | The outside review tools confirmed, and those seen on recent pull requests |
| `PATCH /projects/:id/settings` | With `outsideReviewers` and `confirm: true`: confirm the tools (this computer only) |
| `POST /findings/:id/confirm` | Confirm an outside finding was addressed (this computer only) |

## Trying it with the mock client

`VITE_CODEDEN_MOCK=1 pnpm --filter @codeden/web dev` shows the page with made-up figures. Add `?verification=empty` to the address for a page with no runs yet, `?verification=open` for one project with one pull request that needs you, or `?verification=releases` for that project with releases, nightly runs and syncs.

## Known limits

- The factory's figures are as good as its log: its check times are when a check was decided, a check's cost is in the item's, and a pull request whose head never reached the log has no run (counted on the project).
- Process records are kept only for sessions owning a pull request the record already knows when the event is read: waits before the first run on a pull request aren't counted.
- A release is started by whoever GitHub names as the author of its commit, or as the one who started the workflow: an agent using the owner's sign-in reads as the owner.
- Whether a check is missing rests on the workflow files. A check from outside GitHub Actions that isn't among the project's confirmed CI names, and never reported, can't be known to be missing.
- A job left out by its own condition reads as skipped with the likeliest reason the pull request gives (draft, documentation only, base branch); GitHub doesn't say which condition it was.
- Who confirmed or dismissed a fix-forward candidate isn't recorded; only that it was done on the computer running the app, and why.
- A push's docs-only reading needs GitHub's answer by the time the run starts; a slow answer leaves it unknown (not counted either way).
- Merges are read from the synced pull requests, so a merge older than the sync's window doesn't count towards escapes or finished pull requests.
- A `regression` issue is recorded as an escape only while it is open, and names a pull request only by `#n`. Once recorded, the escape is kept: closing the issue doesn't remove it, and it counts while the pull request's merge is in the window.
- The "All projects" figures use a fix-round limit of 2 for "reached the limit"; each project's block uses its own.
