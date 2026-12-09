# Verification mode

Verification mode gives pull requests opened outside the software factory the same checks a factory item gets: protected paths, size, CI, an independent review by another session, tests, test results, a security pass and UI evidence. Failures go back to the work as fix rounds, and the result is one commit status on the head. Verification never merges anything.

It is part of [How CodeHarden verifies changes](codeharden-verification.md) (principle 3, "The builder does not grade its own work"). [The verification design](codeharden-verification-design.md) has the reasoning; this page says what it does today (phase 2a).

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

## What one run does

1. **Stage 0, before any model call**: protected paths and size. A failure here goes to a person at once.
2. **Stage 1**: CI on the head, and the project's audit command when one is set. CI counts only the check names listed for the project, filled once from the GitHub Actions checks of recently merged pull requests; names filled that way count only GitHub Actions runs, so a commit status of the same name can't stand in for one. CI stays pending while any listed check hasn't reported or started on the head, even beside a failure or other checks still running (those only add to its detail), and goes to a person (`ci_not_started`) after the factory's start grace; it counts as "no CI" only when every listed check reported and was skipped. A check whose result changes is recorded again, and the latest result is the one that counts. The audit runs in a checkout of its own, made from the head commit for the audit and removed after it (never in a session's working folder); when that commit can't be checked out it is skipped, with the reason, and the security check is decided by the review.
3. **Stage 2**: an independent reviewer, a session of its own on the provider the factory would choose (picked again on later passes while none is free), started on the head commit itself, which submits its verdict with `verification_submit_review`: the verdict, the criteria, the vision, the tests, security concerns, each problem as a finding with its cause and file, and optionally a few general lessons.
4. The factory's own rules (`evaluateChecks`) decide the outcome. The status `CodeHarden verification` shows **pending** while it runs, **success** when every check passed, **failure** when a check failed, and stays **pending** when a person is needed. A status GitHub refused is tried again on the next passes, unless a newer run of the pull request has posted its own. A run that ends after a newer run on the same commit started never replaces that run's status, and while the record can't be read no status is sent (it waits for the next pass). A verdict that arrives after its run ended is refused.

## Fix rounds and when a person is needed

- When a check fails and the mode is on, the run waits up to 10 minutes for the reviewer, so one round carries CI's failures and the reviewer's findings together.
- The fixer is chosen by code: the session that opened the pull request when it still exists and can work (the message waits while it is in a turn); otherwise a new session on the pull request's branch. When that session can't work but still holds the branch's checkout on this computer, a person is needed instead, and no round is used.
- Rounds are counted per pull request, across heads, up to the factory's `maxFixAttempts` (2 by default). A round whose message or fixer couldn't be delivered isn't counted, and is tried again on the next pass; a run that was superseded meanwhile sends none.
- A person is needed (an inbox item, and one message to the project manager) when the rounds are used up, when a failure isn't the author's to fix (CI that never started, a protected path, the size limit), when CI stays pending for 2 hours, when no CI check names are listed, or when two reviewers in a row stop without a verdict. An idle reviewer is nudged after 30 minutes and replaced after another 30.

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
- the reviewer's findings;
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
- Every change class gets today's reviewer; choosing a reviewer per class, reusing results across heads, preflight, outside review tools and the Verification page are later phases ([Roadmap](codeharden-verification.md#roadmap)).
