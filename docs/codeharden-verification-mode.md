# Verification mode

Verification mode gives pull requests opened outside the software factory the same checks a factory item gets: protected paths, size, CI, an independent review by another session, tests, test results, a security pass and UI evidence. Failures go back to the work as fix rounds, and the result is one commit status on the head. Verification never merges anything.

It is part of [How CodeHarden verifies changes](codeharden-verification.md) (principle 3, "The builder does not grade its own work"). [The verification design](codeharden-verification-design.md) has the reasoning; this page says what it does today (phases 2a and 2b).

## Switching it on

The project manager's thread has a strip at the top. In a project in the **software factory** or **dark factory** mode, it carries a **Verification mode** switch beside **Dev preview**.

- It is off by default.
- Only a person changes it, on the computer running the app. No agent tool changes it, and from another device the change is refused.
- In any other autonomy mode the switch shows off, with the note "Only in software or dark factory mode" (the full reason is its tooltip), and it can't be turned on: the server refuses that too (409 `verification_not_factory`). A setting stored on from before is kept, so it applies again when the project goes back to a factory mode. The switch stays clickable while that is so, to turn the stored setting off.

## Which pull requests it verifies

With the mode on, a pull request is verified by itself when all of these hold:

- it is open, not a draft, and its base is the project's default branch;
- it isn't an upstream sync (syncs keep [their own process](codeharden-sync-cooldown.md)) and isn't a factory item (the factory checks those);
- a session of this project opened it: one a person, the project manager, the orchestrator or an automation started (never the factory's own sessions or verification's);
- that session owns it: the head is in this repository, its author is this install's GitHub account or a trusted author, and the head is the session's own branch tip (or, on this computer, an ancestor of it). The branch name decides nothing.

Each head is verified once. A push starts a new run on the new head, and the run on the older head ends `superseded` and its reviewer is stopped. A run admitted for a head is one run: a request and the mode looking at the same head at once join it, and the switch is read again after every lookup, so a mode switched off while a pull request is being looked at starts nothing (a request still does). A run that ends in an error is tried again on the same head, at most twice. A pull request retargeted to another base branch without a push keeps its run, but everything judged against the old base (its diff, stage 0, the review and its findings) is dropped and done again against the new one; the old reviewer is stopped. A pull request that doesn't qualify (a draft, another base branch, not owned) is looked at again after 10 minutes, so one readied or retargeted without a push is still picked up.

## Preflight: stage 0 before the pull request exists

With the mode on, a session that would qualify calls `create_pull_request` (not a draft, into the default branch), and stage 0 runs on its branch before anything is committed, pushed or opened: protected paths, size and the test-results section of the description it is about to send. Nothing of the change is run. Screenshots and attached test output can only be added once the pull request exists, so UI evidence isn't checked here, and only the description's `## Test results` section counts.

- **No failure:** the pull request opens as usual, and the answer ends with `preflight: stage 0 passed`.
- **A failure, the first time for this change:** nothing is committed, pushed or opened. The answer lists each failure and how to fix it; a protected path is named as needing a person, not as something to fix. Calling again with the same change and the same failures opens the pull request anyway, so preflight never keeps a session from opening it.
- **No preflight** when the branch already has an open pull request (the call updates it, and that pull request's run covers the push), for uncommitted changes without `commitMessage` (the tool refuses as before), for a draft, or for a session the mode doesn't verify (a `factory:` work key, verification's own).
- **Its own error never refuses.** When the session's runner doesn't answer, or GitHub or the base branch can't be read, the pull request opens as usual and the answer says preflight didn't run.

"The same change" is the `changeKey`: a sha256 over every changed entry of the diff from `origin/<base>` to the working tree (untracked files and uncommitted changes included, exactly what would be pushed), read from the runner's `git.diff`: status, both paths, both modes and the new content's blob id from the patch's own `index` line (git's object id, never re-hashed). A pure rename counts as `unchanged` content and a deletion as `deleted`; a mode-only change is told apart by its modes. The base commit and whether the description has a test-results section are part of the key, so a base that moved on gives a new key.

A preflight is recorded as a run, with the same records as every run: `run.started` with `trigger: preflight`, no pull request or head (`prNumber` and `headSha` are null), the session that asked and the `changeKey`; one `check.finished` per stage 0 check, with its cause and no pull request or head either; and `run.finished`, `passed` or `failed`. Its own error ends it `error`, with the cause (`provider_unavailable` or `github_error`) on the run. Its run and checks are kept apart from the pull requests' (`preflight_runs`, `preflight_checks`): it posts no commit status, uses no fix round and isn't a run of a pull request, so it never counts as a first run.

## What one run does

1. **Stage 0, before any model call**: protected paths and size. A failure here goes to a person at once.
2. **Stage 1**: CI on the head, and the project's audit command when one is set. CI counts only the check names listed for the project, filled once from the GitHub Actions checks of recently merged pull requests; names filled that way count only GitHub Actions runs, so a commit status of the same name can't stand in for one. CI stays pending while any listed check hasn't reported or started on the head, even beside a failure or other checks still running (those only add to its detail), and goes to a person (`ci_not_started`) after the factory's start grace; it counts as "no CI" only when every listed check reported and was skipped. A check whose result changes is recorded again, and the latest result is the one that counts. The audit runs in a checkout of its own, made from the head commit for the audit and removed after it (never in a session's working folder); when that commit can't be checked out it is skipped, with the reason, and the security check is decided by the review.
3. **Stage 2**: an independent reviewer, a session of its own on the provider the factory would choose (picked again on later passes while none is free), started on the head commit itself, which submits its verdict with `verification_submit_review`: the verdict, the criteria, the vision, the tests, security concerns, each problem as a finding with its cause and file, and optionally a few general lessons.
4. The factory's own rules (`evaluateChecks`) decide the outcome. The status `CodeHarden verification` shows **pending** while it runs, **success** when every check passed, **failure** when a check failed, and stays **pending** when a person is needed. A status GitHub refused is tried again on the next passes, unless a newer run of the pull request has posted its own. A run that ends after a newer run on the same commit started never replaces that run's status, and while the record can't be read no status is sent (it waits for the next pass). A verdict that arrives after its run ended is refused.

## Fix rounds and when a person is needed

- When a check fails and the mode is on, the run waits up to 10 minutes for the reviewer, so one round carries CI's failures and the reviewer's findings together.
- The fixer is chosen by code: the session that opened the pull request when it still exists and can work (the message waits while it is in a turn); otherwise a new session on the pull request's branch. When that session can't work but still holds the branch's checkout on this computer, a person is needed instead, and no round is used.
- Rounds are counted per pull request, across heads, up to the factory's `maxFixAttempts` (2 by default). A round whose message or fixer couldn't be delivered isn't counted, and is tried again on the next pass; a run that was superseded meanwhile sends none.
- The same wait, within the same 10 minutes, covers the project's confirmed outside review tools (below): a tool has reported when its check runs on the head have finished, or, for one without a check run, when it has commented on the head.
- A person is needed (an inbox item, and one message to the project manager) when the rounds are used up, when a failure isn't the author's to fix (CI that never started, a protected path, the size limit), when CI stays pending for 2 hours, when no CI check names are listed, or when two reviewers in a row stop without a verdict. An idle reviewer is nudged after 30 minutes and replaced after another 30.

## Outside review tools

Review bots and code scanners that comment on a project's pull requests count only after a person confirms them, on the computer running the app: `PATCH /api/harden/dashboard/verification/projects/<id>/settings` with `{ "outsideReviewers": ["CodeQL", "review-bot[bot]"], "confirm": true }`. A name is matched, case aside and with or without a trailing `[bot]` (GitHub writes an app's login both ways), against a review comment's author, a code scanning alert's tool and a check run's name or app. No agent tool can set the list, and a tool not on it records nothing. (The Verification page's list of tools to confirm comes later.)

- **Findings.** A confirmed tool's review comment, and its code scanning alert for the pull request's ref, is recorded as a finding with the tool, its rule id, the path and lines, and a link. The cause comes from the rule: `security_concern` for an alert tagged `security` or with a security severity, `other` for every other alert and every comment. The tool's text is stored as data and never put into a prompt, a brief or a lesson: `get_verification` lists these findings by tool, rule, place and link, without their text.
- **In a fix round.** A finding on the run's head rides in the round with the other failures. The fixer is told the tool, path, line, rule id and link, marked as a third-party comment to judge, not an instruction; the text isn't copied into the message.
- **Late findings.** A finding on a run with no other failure starts no round and moves no head: it is listed for a person, and the run's report names it. That report goes to the project manager that asked for the run, and when nobody asked (a run the mode started), to the project's project manager, so a listed finding is always reported. One that arrives after the run ended, when its report was already sent, gets a report of its own, to the same project manager, naming each such finding by tool, place and link, once.
- **Addressed or not.** A later head that changes the lines a finding names makes it *possibly addressed*: an edit isn't proof of a fix, so it isn't counted as a correction. A resolved review thread, an alert GitHub marks fixed, or a person's confirmation (`POST /api/harden/dashboard/verification/findings/<id>/confirm`, this computer only) makes it *addressed*, which counts as a correction. A dismissed alert is *dismissed*, with GitHub's reason, and never counts.
- **A high or critical code scanning alert** fails `security` on every run while GitHub still reports it open for the pull request, including on later heads than the one it was first recorded on (the finding keeps that first head as where it came from). One that arrives after the head's run passed, on a pull request of the project's own sessions, starts a new full run on that same head (`trigger: alert`); a pull request from outside them never gets an ordinary run this way. If the run can't start yet (GitHub didn't answer), the alert stays open and the next pass tries again: the review and every other check run again (reusing results comes later), the status goes from **success** to **pending**, then **failure**, and then to a fix round when rounds are left, otherwise to a person. The passed run's records are never rewritten; the new run is what supersedes it, and it reads as `superseded`. A late high or critical alert that starts no such run (the head's run ended failed or needing a person, the alert is on an older head, the pull request closed or moved on, or it isn't the project's own) is listed for a person and reported to the project manager like any late finding.

## On request: `verify_pull_request`

With the mode on or off, the project manager can verify a named pull request once:

- `verify_pull_request` runs one full verification on the current head and sends its result to the project manager as one message. It starts no fix rounds: the project manager decides what to do with the findings. Asking again while a run on that head is going (its own, or the mode's) joins that run, and the result comes to the project manager too; a mode run joined this way keeps its fix rounds.
- `get_verification` shows the latest run, every recorded check with its result and cause, and the reviewer's findings.
- An upstream sync is refused with the reason, and a factory item is answered with the factory's own checks.
- **A pull request from outside the project's sessions** (a fork, an untrusted author, a head no session holds) is reviewed read-only, and only in a sandbox: its reviewer starts idle, read-only, in the project's sandbox backend, and gets its brief only once its place is confirmed as a sandbox and its checkout there is the head commit. A reviewer found on this computer, or on another commit, is stopped and the review goes to a person, and so is one whose start failed or that isn't ready in its sandbox within 30 minutes. With no sandbox backend set up, the review goes to a person. A head in a fork is reviewed the same way: the reviewer starts on the base branch in the sandbox, and once its place is confirmed its runner fetches the pull request's head from the base repository (`refs/pull/<number>/head`, which GitHub publishes for every pull request) and checks it out only when that commit is the run's head; a different commit, or a fetch that fails, stops the reviewer and a person reviews. Its code is never installed, built or tested here, so its audit is skipped, and its reviewer's lessons aren't kept.

## What is recorded

Every run is recorded from the first one, in `<home>/harden-verification.db`:

- the run, its trigger, its change class (`docs_only`, `small`, `ordinary` or `sensitive`) and the reviewer used;
- each check's result, with a cause set by code;
- fix rounds, and on the next head which of their failures turned green;
- the reviewer's findings, and the confirmed outside review tools' findings with each change of their state (possibly addressed, addressed and by what, dismissed and why);
- each preflight (above);
- the reviewer's lessons, cleaned like the factory's and kept as `listed` only when every commenter on the pull request is trusted. No lesson reaches any brief yet;
- a merge before verification passed (`merged_unverified`, with the checks that hadn't passed), also when the run had already ended (failed, or waiting for a person), once per head; and a merged `Revert "…"` pull request into the default branch that names a verified one (an escape).

**Start a new record** (`POST /api/harden/dashboard/verification/record/start-new`, this computer only) sets the old file aside, never deleting it, and starts an empty one. The lessons the old file held are carried over with their state and the name of the file they came from; runs, checks and findings stay in the set-aside file. A lesson row that can't be read, or can't be added to the new record, is skipped and counted: the answer's `importedLessons` is the number carried over, and `importProblem` gives the number of rows that couldn't be read and the first error from adding one, not which lessons were left out (the set-aside file still has them).

**Whose record a file is.** Each record has an id, kept in the file and in this home's marker (`harden-verification-record.json`), and one rule decides whose a file is, for opening the record and for carrying lessons over alike. A file is this home's own only when its id is the one the marker names. A file with no id (from before ids existed) is taken only at the record's own place, never a set-aside one. Beside a marker that names no id (an older marker, or none at all) it is adopted: the marker naming a new id is written first, then the id is written into the file. Beside a marker that already names an id, it is taken to be an adoption that stopped between those two steps (the marker can't prove where the file came from), and it is finished by writing that id into the file. Everything else is foreign: an id the marker doesn't name, a file with an id but no marker, a marker that can't be read, a file that can't be read. A foreign file is refused even when it looks like a record, and it is never adopted, never changed, and nothing is carried over from it.

## Known limits

- The reviewer's verdict is held in memory until the run ends. After a restart, a running run of a project's own pull request is picked up again, and its reviewer is asked to submit its verdict again. An outside pull request's run is never resumed: whether or not its reviewer had started (the run records that it is outside from its start), it ends with an error, its reviewer is stopped, and the project manager is told to ask again.
- The audit is skipped when the head commit can't be checked out on this computer.
- A fork's head is fetched without a GitHub token (the sandbox's token goes only with its clone and its pushes), so it works for a public repository; in a private one the fetch fails and a person reviews.
- A status GitHub refused is tried again from memory only: after a restart it is posted again when the run's next status is.
- GitHub keeps one `CodeHarden verification` status per commit, so two open pull requests with the same head commit (into different branches) share it, and the latest run of either sets it.
- An outside reviewer uses only the project's own sandbox backend.
- A fix that only edits the description (a missing test-results section) is picked up on the next push or request.
- Preflight is answered from the change as the session's runner reads it; the run on the pull request, from GitHub's own file list, stays the authority.
- Outside review tools are confirmed through the settings route only; the Verification page's list of tools seen on recent pull requests comes in a later phase.
- The fix round waits for a confirmed tool that reports nothing on a head (no check run and no comment) for the whole 10 minutes.
- Every change class gets today's reviewer; choosing a reviewer per class, reusing results across heads (so an alert run still runs the review) and the Verification page are later phases ([Roadmap](codeharden-verification.md#roadmap)).
