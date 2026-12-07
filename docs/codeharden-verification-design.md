# Design: verification mode, verification records and the Verification page

**Status: proposed, not approved.** Nothing here is built. This page is the design for the planned part of the verification overview, "How CodeHarden verifies changes, syncs, releases and updates" (a draft of `docs/codeharden-verification.md`, not on `harden` yet; its part "Planned: how verification runs, is measured and improves" is the starting point): a verification mode for pull requests made outside the factory, an append-only record of every verification, measures and lessons built on it, and a Verification page under the Dashboard. It follows that page's six principles; principle 6, code before model calls, decides most choices below.

## 1. Goals and non-goals

**Goals**

1. **Verification mode.** In a project in software factory or dark factory mode, a switch on the PM thread ("Verification mode") puts every pull request opened by a session that a person, the PM or an automation started through the checks the factory applies to its own work: protected paths, size, CI, an independent review by a session that did not write the change, tests, test results, a security pass, UI evidence, and fix rounds up to a limit. With the switch off, "verify PR 123" or "verify this" in the PM thread runs the same verification once, for that pull request.
2. **Fast and accurate.** Cheap code checks first, code jobs and the model review in parallel, a person last. On a new push, only what the push can affect runs again; a green result always comes from a full run on that head. A flaky test is retried once and recorded.
3. **Observable and measurable.** An append-only record of every verification run and every check in it, and the measures of section 3.3 computed from it.
4. **Learning.** Each failure gets a cause; corrections are recorded and reach later agent sessions; each lesson is measured and retired when it doesn't reduce its failure; a repeated correction is proposed as a code check first.
5. **A Verification page** under the Dashboard entry, organised by project like the Dashboard.

**Non-goals**

- No automatic merge. Verification reports; the owner merges (the factory's `autoMerge` stays off for this path, and nothing here reads it).
- Upstream sync pull requests are never verified, merged or labelled by this. They keep their own path ([The 48-hour quarantine](codeharden-sync-cooldown.md)).
- No change to the factory's own pipeline, to its checks for factory items, or to CI's workflow (`.github/workflows/ci.yml` stays upstream's).
- No check is loosened anywhere. Verification only adds a status, records and fix rounds.
- Pull requests from people outside the project are not verified automatically (only on request, and then without running their code on this computer; section 3.1, the ownership test and the outside reviewer).
- No new Drizzle migration (section 6).

## 2. What exists today

| Part | Where | What it does |
|---|---|---|
| Merge checks | `apps/server/src/services/factory/checks.ts` | `evaluateChecks(CheckInputs)`: pure; returns the eight checks (`protected_paths`, `size`, `ci`, `review`, `tests`, `test_results`, `security`, `ui_evidence`) and an outcome (`pass`, `pending`, `fail`, `escalate`). Names and states in `packages/contracts/src/factory-api.ts` (`MergeCheckName`, `MergeCheck`, `ReviewVerdict`, `FactoryTuning`) |
| Verify step | `apps/server/src/services/factory/verify.ts` | `advanceVerifying`: gathers the inputs (PR details, evidence, audit, inherited CI), records the checks, starts or nudges the reviewer, then a revise round, a failure, an escalation or "ready for you". Works on `FactoryItem`s only |
| Reviewer choice | `reviewer-choice.ts` | `pickReviewer`: pure; another provider than the builder's when one is available, else `reviewerFallback` (`builder`, `any`, `wait`) |
| Reviewer session | `reviewer.ts`, `sessions.ts` (`startReviewer`), `apps/server/src/mcp/tools/factory/builder.ts` (`factory_submit_review`, available to sessions whose work key starts `factory:review:`) | A fresh session on the PR's head; the verdict is a `ReviewVerdict` |
| One approval, one head | `approval.ts`, `recheck.ts`, `diff-key.ts` | An approval covers the head it reviewed; `prDiffKey` fingerprints what the PR itself changes, so a head that only brought the default branch in keeps the approval; any other new head owes a re-check of what changed (`git range-diff`) |
| Re-reviews | `rereview.ts` | A stopped item whose PR moved on goes back to review, at most `MAX_AUTO_REREVIEWS` times |
| Audit | `outcomes.ts` (`runAudit`) | Runs `FactoryTuning.auditCommand` in a worktree, five-minute limit |
| Lessons | `lessons.ts`, `packages/contracts/src/factory-lessons.ts` | Up to 3 lessons per verdict, kept per project from trusted work only (`comment-trust.ts`), into briefs a day later (`LESSON_BRIEF_DELAY_MS`), 20 per brief (`LESSONS_IN_BRIEF`), forgotten by a person for good; `learnFromReviews` switches it off. Nothing measures their effect |
| Scorecard | `scorecard.ts`, `packages/contracts/src/factory-scorecard.ts` | Computed on read: first pass, revise rounds, reverts, cost per merge, median time to merge, by builder, reviewer and pair, over 7, 30 or 90 days; factory items only |
| Spot-checks | `spot-checks.ts`, `packages/contracts/src/factory-spot-checks.ts` | A person's look at a share of factory merges; "Found a problem" is recorded |
| Factory panel | `apps/web/src/components/factory/` (`lessons-card.tsx`, `scorecard-card.tsx`, `spot-checks-card.tsx`) | Shows the three above |
| Dashboard | `apps/server/src/harden/dashboard/` (`merge-rule.ts`, `ack-files.ts`, `actions.ts`, `history.ts`, `store.ts`, `routes.ts`), `apps/web/src/components/harden/dashboard/`, [docs](codeharden-dashboard.md) | Cross-project rollup; never offers Merge with a failed, running or missing check; acknowledgements; merges pinned to the head and the facts shown. Its history is replayed from the event log plus daily snapshots in `<home>/harden-dashboard.json`; no table. It reaches the factory through `s.factory.ctx` without changing it (`services-deps.ts`) |
| Sidebar entry | `apps/web/src/components/harden/dashboard/nav-row.tsx` (`DashboardNavRow`), placed by one call site in `apps/web/src/components/shell/sidebar/sidebar.tsx` | The fork's Dashboard row |
| PM thread strip | `apps/web/src/components/harden/dev-preview/bar.tsx` (`DevPreviewBar`, `DevPreviewPmBar`), placed by call sites in `thread/thread-view.tsx` and `orchestration/role-chat.tsx` | The strip under the PM thread's header |
| PM tools | `apps/server/src/mcp/tools/pm/index.ts`, all tools listed in `apps/server/src/mcp/tools/index.ts` (`allTools`) | Each tool names its roles (`apps/server/src/mcp/define.ts`) |
| Sessions and PRs | `packages/contracts/src/entities/session.ts` (`Session.pr`, `startedBy`, `workKey`), `packages/contracts/src/work.ts` (`StartedBy.kind`: `user`, `orchestrator`, `pm`, `automation`) | Which session opened which pull request, and who started it |
| Event log | `apps/server/src/events/store.ts`, `events` table in `apps/server/src/db/schema-core.ts`, `packages/contracts/src/events.ts` (`EventEnvelope`, a discriminated union of upstream's types) | Append-only, projections in the same transaction; `subscribe` delivers committed events |
| Fork data precedent | `apps/server/src/harden/sandboxes/ledger-db.ts`, [cloud sandboxes, decision 15](codeharden-cloud-sandboxes.md) | The fork's own SQLite file through `node:sqlite` with a `meta` schema version, outside upstream's migrations |
| System prompt hook | `apps/server/src/services/sessions/launcher.ts` calls `withDecisionGuidance` (`apps/server/src/services/harden/pm-guidance.ts`), a registered call site | The fork appends text to a session's system prompt |
| CI and tests | `.github/workflows/ci.yml`, `vitest.config.ts` (both upstream's) | One build-and-test job; `pnpm test` on pull requests into `harden` that are ready for review |

Missing today: any check, review or record for pull requests made outside the factory; any per-check record of CI; any measure of whether a lesson worked.

## 3. Design

### 3.1 Verification mode and the on-request path

**Where it lives.** Server: `apps/server/src/harden/verification/` (service, stages, reuse, records, measures, learning, routes, GitHub port, prompts). Contracts: `packages/contracts/src/harden-verification*.ts`. Web: `apps/web/src/components/harden/verification/`. The service reuses the factory's pure functions by import (`evaluateChecks`, `pickReviewer`, `protectedHits`, `changeSize`, `hasTestResults`, `docsOnly`, `runAudit`, `cleanLessons`, `lessonKey`, `untrustedCommenters`) and its GitHub port through `s.factory.ctx`, as the Dashboard does. It never writes a `FactoryItem`.

*Why not make these pull requests factory items:* that changes upstream's item sources, WIP limit, scorecard, digest and auto-merge paths, dozens of upstream lines that every sync would have to keep.

**The switch.** `VerificationProjectSettings.mode` (section 4), default off. Shown in the PM thread's strip, rendered from the fork's `bar.tsx`, so the existing call sites carry it. It is enabled only while the project's autonomy mode is `software_factory` or `dark_factory`; in another mode the setting is kept, shown as "off while the project isn't a factory", and nothing new starts (runs in flight finish). Only a person changes it, through the settings route; no MCP tool changes it, so no agent can switch verification off.

**Which pull requests qualify (mode on).** Decided by code, `qualifies(pr, session, project)`:

- open, not a draft (a draft starts when it is marked ready, as CI does), base branch is the project's default branch;
- **owned** by a session of this project (the ownership test below) whose `startedBy.kind` is `user`, `pm`, `orchestrator` or `automation`, and whose `workKey` does not start with `factory:` or `harden:verify:`;
- not a factory item's pull request (the factory verifies those already);
- not an upstream sync, by the Dashboard's own test, reused (`isSyncPr` in `apps/server/src/harden/dashboard/facts.ts`: a `sync/` head branch, a title naming an upstream sync, a `sync-*` label, or a "Sync quarantine" status that says the quarantine applies or reports anything but a pass).

Pull requests from automation sessions are verified like any other (section 10, decision 1). A pull request opened by the upstream-sync review automations is a sync, which the last rule refuses.

**The ownership test.** `Session.pr` alone is not proof. The GitHub sync links a pull request to the newest session whose `branch` equals the PR's head branch name (`prOf`, `apps/server/src/services/github/sync.ts`), and `PrFollowUp.handle` (`follow-up.ts`) then writes that link into `Session.pr`. A pull request someone else opened from a branch of the same name would carry the link too. So a pull request is owned by session *S* only when all three of these hold, each read by the verification's own GitHub port and runner calls, never from the branch name:

1. **The head is in this repository.** The PR's head repository is the project's repository, not a fork (`head.repo.full_name` from `pulls.get`). A fork's pull request fails, whatever its branch is called.
2. **The author is this install or a trusted author.** The PR's author is the GitHub account the app uses (`viewerLogin`) or one of `FactoryLimits.trustedAuthors`, tested with the factory's own `trustedLogins` and `isTrustedAuthor` (`factory/trust.ts`). `create_pull_request` opens a session's pull request with the app's own account (`services/github/pull-requests.ts`), so a session's pull request passes. Someone else's fails, unless the owner has made them a trusted author.
3. **The head is a commit *S* itself holds.** The PR's head sha equals the tip of *S*'s own branch in *S*'s own checkout, as *S*'s runner reports it (`git.branches`, the local branch named `S.branch`, through `runnerForSession`). For a session on this computer, an ancestor of that tip also passes (`git merge-base --is-ancestor`, run in the project's repository, which the session's worktree shares). For a sandboxed session, the test is equality only, so a session with unpushed commits is checked again after its next push. The tip is read from the session's checkout, not from GitHub, so a commit pushed to the branch from anywhere else doesn't pass.

The test runs on every new head. A pull request that fails it is an **outside pull request**: it never qualifies automatically, and on request it is verified under the outside rules below.

**On request (mode off, or a pull request that doesn't qualify).** The PM tool `verify_pull_request { number, reason? }` (role `pm`). "verify this" is resolved by the PM to a number from its thread; the tool never guesses. It refuses a sync pull request (with the reason), a closed or merged one, and a project without GitHub; for a factory item's PR it answers with the factory's current checks instead. It starts one run for the current head, or joins the run already active for it, and returns the run id. The result is posted back to the PM's session as one message when the run ends. On request there are no automatic fix rounds and no re-runs on later pushes ("once"); the PM decides what to do with the findings and may ask again, which then reuses what it can (section 3.2). An outside pull request (one that fails the ownership test) is verified without the local test jobs and without the audit command, which both run in a checkout of its head; `local_tests` is `skipped` and the audit is recorded as skipped, both with the reason (step 4 below says how `security` shows it). Its review follows the outside rule under **The reviewer** below.

A second PM tool, `get_verification { number }`, returns the latest run's checks and findings. A Verify button on the Verification page and on a Dashboard row starts the same run for a person.

**What one run does.**

1. Read the PR (`prDetails`: files, renamed paths, body, head, `diffKey`, CI state, mergeability) and the evidence lookups the factory uses.
2. Stage 0 (section 3.2). A `protected_paths` escalation or a `size` failure ends the run as `needs_person` before any model call.
3. Stage 1 and 2 in parallel: CI, the audit, the optional local tests; one reviewer session.
4. Evaluate `evaluateChecks` with `type: null` (so a docs-only change is reviewed too: nothing is skipped that the factory would check), `revert: false`, `largeChange: null`, the project's `factoryLimits`, `factoryTuning` and protected areas. `auditConfigured` is true when the project has an `auditCommand`, whether or not this head may run it; `audit` is the result once it has run, and null before.
   - **A skipped audit** (an outside pull request) is never passed as `auditConfigured: false` or as a clean `audit`. The caller passes `auditConfigured: true` and `audit: null`, so `evaluateChecks` returns `security` as pending ("Audit not run yet"). The verification then rewrites that one check with its own pure rule, `withSkippedAudit`: the reviewer's concerns → `fail`; no verdict yet → `pending`; otherwise `pass`, with the detail "Audit skipped: an outside pull request's dependencies aren't installed here; the reviewer found no security concerns". It then recomputes the outcome in the factory's order: escalate, then fail, then pending, then pass. The `check.finished` record carries `auditSkipped` and the reason, and the status text names the skip. A test holds `withSkippedAudit` and the outcome to `evaluateChecks` on every other input.
5. Record every check as it finishes; post the commit status.
6. Mode on: failures go to a fix round (below). Request: report.

**The reviewer.** A fresh agent session on the PR's head, work key `harden:verify:review:<runId>`, chosen with `pickReviewer` and the project's factory tuning, so it runs on another provider than the author's when one is available and is never the session that wrote the change. The brief is the factory's review brief adapted to a pull request without an issue (acceptance criteria are the PR's own description), plus the lessons in force (section 3.4). It submits with `verification_submit_review`, available only to sessions with that work key: `ReviewVerdictSubmission` plus `findings` with a cause each (section 4). A verdict is stored for the head it was asked about. Whether it ran cross-provider is recorded and shown.

**The reviewer of an outside pull request.** The factory's brief tells its reviewer to run the tests and allows installing dependencies (`factory/prompts.ts`). Both would run the pull request's code wherever the reviewer runs. The factory itself has no rule to reuse here: it never reviews code written outside it, since its builders write every change and an untrusted issue needs a person to let it in. So an outside pull request's reviewer works under these rules:

- **The brief.** It allows reading only: the diff and the files. It never mentions installs, scripts, builds or tests, and nothing is carried over from the factory brief's permission to install or run them.
- **The permission level.** The session starts at `read_only`, so it can't edit, commit or push (`AutonomyLevel`, `packages/contracts/src/common.ts`). `read_only` alone doesn't stop the PR's code from running, though: an agent session at `read_only` may still run the project's checks (`allowChecks` is false only for the read-only roles, the orchestrator and PMs, in `packages/providers/src/claude/permissions.ts`, `acp/policy.ts` and `opencode/policy.ts`). And running the project's tests runs the pull request's code.
- **The enforcement is the session's place.** The reviewer is started in a sandbox with the fork's per-session placement (`hardenPlacement` on the start request, checked by `HardenSessionPlaces`, `apps/server/src/harden/sandboxes/session-place.ts`). It uses the project's own sandbox backend when the project has one, otherwise the first set-up backend in Settings › Sandboxes (Docker or a cloud backend), so anything the session runs stays in the sandbox.
- **The place is checked before the first turn.** The session is started idle: no `input` on the start request (the session then waits for its first message), and no `untilChecksPass`. The verification service reads the session's place from its runner record and sends the brief, the session's first turn, only once that place is a sandbox. It reads the place again after every restart, before any further message. If the session is on this computer (for example, its placement could not be kept), it is stopped at once, no message is sent to it, and any verdict it gives is not used.
- **Every other sender is gated too.** Messages to the session that don't come from the verification service go through the fork's one write gate, `hardenAssertWritable` (`harden/sandboxes/hooks.ts`). That covers restart recovery's continue message (through `hardenContinueMessage`, before `continueAfterRestart`) and a person's message, steer or answer (`hardenStoppedSandboxGuard`). The gate gains one refusal: an outside reviewer whose place is not a confirmed sandbox, read from the fork's placement record, never from the runner the session would default to. A session with no placement record counts as on this computer. On that refusal, recovery fails the session (`launcher.fail`) instead of resuming it on the home runner, and the run treats it as stopped. The verification service queues nothing for the session before its place is confirmed, so the outbox recovery flushes holds nothing for it. This needs no new call site: both gates are fork files whose call sites are already registered.
- **Without a sandbox.** When no sandbox backend is set up, or the placement fails, no review session starts. CI and the stage 0 code checks still run, `review` goes to a person with cause `no_safe_place`, and no fix round is used.

**Fix rounds (mode on).** Up to `FactoryTuning.maxFixAttempts` (default 2) per pull request, counted across heads. Each round carries every failure known at that moment: when a stage 1 check fails while the review is still running, the round waits for the verdict up to `waitForReviewMinutes` (default 10), so one round carries CI's failures and the review's findings together. The fixer is chosen by code: the session that opened the PR when it exists, isn't archived and its provider is available (the message is queued until the session is idle, never sent into a running turn); otherwise a fixer session on the PR's head branch, work key `harden:verify:fix:<runId>`. A failure no code can fix (`notAuthorFixable`, e.g. CI never started) goes to a person without using a round. When the rounds run out, or a check escalates, the run ends `needs_person`: an inbox item for the project (the Dashboard lists it), and one message to the PM.

**The commit status.** Context `CodeHarden verification` on the head: `pending` while running and while it needs a person ("needs you: protected paths"), `failure` when it failed, `success` only for `passed`. A person's accept on the Verification page (this computer only, like a Dashboard merge) posts `success` with "accepted by a person" and records an override. Because the Dashboard never offers Merge while a check is running or failed (`merge-rule.ts`), the status adds a blocker there without any change to the merge rule. It never merges anything.

**Run states.** `running` → `passed` | `failed` | `needs_person` | `superseded` (a new head) | `abandoned` (closed or merged first; a merge while not passed is recorded as `merged_unverified`) | `error` (a port failed three times; retried on the next pass).

### 3.2 The staged order, and what is reused on a new push

| Stage | Time | Decided by | What |
|---|---|---|---|
| 0 | Seconds | Code, from GitHub's metadata only | `protected_paths`, `size`, `test_results`, `ui_evidence`, kinds of files changed. Always recomputed (it costs nothing) |
| 1 | Minutes | Code, in parallel | `ci` (read from GitHub, never run here), `security`'s audit part (`auditCommand`), `local_tests` (optional, per project) |
| 2 | Minutes, alongside stage 1 | A model | `review`, `tests` adequacy and the security read, in one reviewer session |
| 3 | A person | A person | Merge, accept, acknowledge |

Stage 0 failures of evidence (`test_results`, `ui_evidence`) don't hold back stages 1 and 2: the fix adds a section or an attachment, which changes neither the head nor the `diffKey`, so nothing is redone. `protected_paths` and `size` stop the run before the model call.

**CI.** Verification computes `ci` itself, from the head's check runs and commit statuses. It does not take the factory's combined state (`FactoryPr.checks`, from `checksFor` in `factory/github-port.ts`), which counts every commit status, including its own, and counts skipped or neutral runs as success. It passes the state it computed to `evaluateChecks` as `pr.checks` (`success`, `failure`, `pending` or `none`) with `pr.failedChecks`, so the factory's own `ci` rule decides from it.

- **Which checks are CI.** The project's CI checks are a list of names, `VerificationProjectSettings.ciChecks`. The factory names no CI checks (it counts everything), so the list is the verification's own. Only names on this list count as CI. The verification's own `CodeHarden verification` context, the "Sync quarantine" status and any other status or check run never satisfy `ci`.
- **How the list is filled.** Code fills the list once, with the check runs GitHub Actions reported (the check run's `app.slug` is `github-actions`) on the heads of the five most recently merged pull requests into the default branch. That works for a repository whose workflows run only on pull requests. The page shows the list, and a person can change it on this computer.
- **While the list is empty** (no merged pull request has Actions check runs yet), `ci` can't pass. The page offers the names seen on the pull request's own head as **unconfirmed**, and they count only after a person confirms them. Until then `ci` is pending ("CI checks not confirmed"). After the factory's CI start grace (`ciGraceMs`) it goes to a person with cause `ci_unconfirmed`, and no fix round is used.
- **What passes.** `ci` is `success` only when every listed check concluded `success` on this head, at least one of them did, and no check run or status is pending or failed (its own status aside). The one exception: a listed check that GitHub reports on the head as `skipped` (its job's own condition skipped it) is not required on that head.
- **A listed check that didn't report.** A listed check with no check run on the head, such as a workflow its path filter kept from starting, counts as not yet started, never as not required. `ci` stays pending until the CI start grace, then goes to a person with cause `ci_not_started`, naming the missing checks. A `neutral` conclusion is treated the same way.
- **What fails.** Any failed check run or status, listed or not, makes `ci` `failure`; its own status never does.
- **No CI at all.** When no listed check reported on the head, or every listed check reported `skipped`, the state is `none`. With `requireCi` on, the factory's start grace and "CI never started" (`ci_not_started`) apply, so a stray success elsewhere can't hide missing CI. With `requireCi` off, `evaluateChecks` sets `ci` to `skipped`. The reason is recorded and named in the status text ("verified without CI: no CI check ran"). A skipped `ci` is never counted as a test result: the full run then needs `local_tests` passed with the confirmed `test` command on that head, or it ends `needs_person`.
- **Elsewhere its own status still counts.** The Dashboard's merge rule (`merge-rule.ts`, `facts.ts`) still reads the `CodeHarden verification` status as a check, so a running or failed verification blocks the Dashboard's Merge.
- **CI that never ends.** CI still pending after `ciPendingMinutes` (default 120) sends `ci` to a person, with cause `ci_stuck`, and uses no fix round. The run stays open, so a later result is still recorded. On a failure, the failed jobs are re-run once per head through GitHub's "re-run failed jobs"; a pass on that re-run records `ci` as passed with `flaky: true` and the job names. Verification never edits CI's workflow: CI stays the authority for the full suite on every head.

**Local tests (optional, off by default).** Two commands per project, `test` and `testRelated` (with a `{files}` placeholder), stored only in `<home>/harden-verification.json`, written only by a person on this computer through the settings route with `confirm: true`, never read from the repository and never set by an agent (the same rule as the dev preview's command). The page offers a suggestion for a Vitest repository (`pnpm exec vitest run`, `pnpm exec vitest related --run {files}`) through that confirmation. They run only for a head that passes the ownership test (section 3.1); otherwise `local_tests` is `skipped`, with the reason. Where they run follows where the project's sessions run:

- **A project on this computer:** in a detached worktree of the head that the service creates and removes.
- **A sandboxed project (Docker or a cloud sandbox):** inside the review session's sandbox, on the pull request's head, through that session's runner, the way the dev preview runs a sandboxed session's command (`harden.preview.*`, `apps/runner/src/harden/preview.ts`, on the shared engine in `packages/providers/src/harden/dev-preview/`). The runner gets new commands, `harden.verify.start`, `harden.verify.status` and `harden.verify.stop`. Never on this computer (section 10, decision 2).
  - The server sends only the stored, confirmed commands, and the file list for `testRelated`.
  - It believes only answers about the job it started, from that session's own runner.
  - A job's processes are ended only through the engine's process table.
  - No runner, agent or request can name a command.
  - If the review session's sandbox is gone before the job ends, the job runs again in the next review session's sandbox.

**Flaky tests.** A failed local test run is run once more for the failing files only (Vitest's JSON reporter names them; without it, the whole command once more). A pass on the retry records `local_tests` as `pass` with `flaky: true` and the test files. A flaky result is shown on the run, counted, listed on the page, and named in the status text ("verified; 1 flaky test recorded"); it is never a plain pass. A test file flaky three times in 14 days becomes a finding for the owner on the page.

**Reuse: the exact rule.** Each reusable check result is stored with `inputKey = sha256(check, checkVersion, settingsKey, inputs)`; `checkVersion` is a constant in the check's module, raised whenever its logic changes.

| Check | Its inputs | Reused on a new head when |
|---|---|---|
| `review` (whole) | the PR's `diffKey` | the new head's `diffKey` equals the reviewed head's and is not null (the factory's own rule in `approval.ts`) |
| `review` (delta) | the reviewed head, the new head | the new head descends from the reviewed head: only `git diff <reviewed>..<new>` is reviewed, with the previous verdict and findings in the brief; at most two deltas in a row, then a whole review |
| `security` audit | blob shas of the dependency files (lockfiles, manifests and install settings: the `dependencies` group of the factory's `clashGroup`, `fast-merge.ts`), the command | none of those blobs changed and the stored result is under 24 hours old (advisories change) |
| `local_tests` | changed files since the last passing head, their blob shas, the commands | the new head descends from it and no test or build configuration file changed (`vitest.config.*`, `tsconfig*`, `package.json`, lockfiles, the CI workflow); then `testRelated` runs for the changed files plus every file that failed before |
| `ci` | — | never reused: GitHub runs CI on every head |

Never reused: across a non-descendant head (a force push or a rebase that changed the PR's own lines), after a settings change (`settingsKey` differs), when the stored result failed, or when the record can't tell.

**Reuse can make a result red sooner; it never makes it green.** A run that reused anything ends `passed` only after the full run on that same head: every stage 0 check, CI's full result on the head, the audit without reuse (for an outside pull request, the skipped audit and `security` as `withSkippedAudit` gives it, as a skipped `local_tests` does), and, when the project has a confirmed `test` command and the head may run it, `test` (not `testRelated`). With no local test command (the default), or a head that may not run it (an outside pull request), `local_tests` is `skipped` with the reason. The full run's test result is then CI's full result on that head alone, and reuse never involves `testRelated`. When `ci` itself is `skipped` (no CI check ran and `requireCi` is off), there is no test result: the run passes only with `local_tests` passed on that head, and otherwise goes to a person. The full run starts as soon as the fast one has no failure, so it usually overlaps it. The one exception is the review: a whole-review reuse by equal `diffKey`, or a chain of at most two delta reviews that each covered exactly the commits between reviewed heads, counts for the new head. That is the factory's own approval rule, and the chain limit bounds how far it stretches.

### 3.3 Records and measures

**The record.** Append-only rows, one per fact, never updated or deleted, in the fork's own SQLite file (section 6). A projection of the current state of each run and check is written in the same transaction as the row that changes it, so it can be rebuilt by replaying the rows. Kinds (schemas in section 4): `run.started`, `check.finished`, `run.finished`, `fix.started`, `fix.finished`, `override.recorded`, `escape.recorded`, `flaky.recorded`, `lesson.recorded`, `lesson.changed`, `mode.changed`.

Each `check.finished` says what ran (check, stage, version), on which head, the trigger, when it started and finished, its duration, its model cost (the reviewer's and fixers' session cost from the usage ledger, as `item-cost.ts` reads it), its result, the cause of a failure, whether it was reused and from which run, and who decided (code, CI, a model with provider and model, a person). Each `fix.finished` says who or what fixed it: the owning session, a fixer session, a person's push, or nobody, and which checks turned from fail to pass.

**Causes.** A fixed list (`VerificationCause`), set by code wherever code can tell:

| Source | Cause |
|---|---|
| `protected_paths`, `size`, `test_results`, `ui_evidence` | `protected_path`, `oversize`, `missing_test_results`, `missing_ui_evidence` |
| CI's failed job or check name, matched against the project's names (`typecheck`, `lint`, `test`, `build`, configurable on the page) | `type_error`, `lint`, `test_failure`, `build`, `ci_other`, `ci_not_started` |
| The verdict's structure | `criterion_unmet`, `vision`, `missing_tests` (tests not adequate), `security_concern` |
| The audit | `vulnerable_dependency` |
| The reviewer's `findings[].cause` | any of the above plus `defect`, `docs_mismatch` |
| Infrastructure | `reviewer_stalled`, `provider_unavailable`, `github_error`, `conflict`, `ci_stuck`, `ci_unconfirmed` (no confirmed CI check names yet), `no_safe_place` (an outside pull request with no sandbox for its reviewer) |
| Anything else | `other` |

**Measures**, per project and over all projects, for windows of 7, 30 and 90 days (`ScorecardDays`), and per day for the trend. A pull request is *finished* in the window when its last run ended `passed`, `failed` or `needs_person` there, or it merged.

| Measure | Formula |
|---|---|
| First-pass rate | PRs whose first run on their first head passed with no fix round ÷ finished PRs |
| Time to verified | median and p90 of (`passed` run's end − the PR's first `run.started`), over PRs verified in the window; also time to first feedback: median (first failing check's end − run start) |
| Cost per verified PR | model cost of every run and fix round of the finished PRs ÷ verified PRs (failures' cost included, as `costPerMergeUsd` does) |
| Fix rounds | mean and distribution (0, 1, 2, limit reached) of rounds per finished PR |
| Failures by check, by cause | count of `check.finished` with `fail`, one per check per head |
| Reuse rate | reused results ÷ (reused + executed) among `review`, `security` and `local_tests` |
| Flaky rate | results with `flaky: true` ÷ executed `ci` and `local_tests` results |
| Overrides and acknowledgements | accepts by a person, acknowledgements a person gave on a Dashboard merge of a PR the record knows (the fork's `actions.ts` adds an `override.recorded` of kind `acknowledge`), and `merged_unverified` |
| Escapes | escapes recorded against PRs merged in the window ÷ verified merges in the window; by the check that should have caught them |
| Slowest checks | p50 and p90 of `durationMs` per check |

**Escapes.** Recorded three ways: by code when a merged, verified PR is reverted on the default branch (a later merged PR titled `Revert "…"` that names it); by code when a trusted author opens an issue labelled `regression` that names a merged, verified PR; and by a person on the page. Each names the check that should have caught it (a person's choice, `unknown` until then) and a cause.

### 3.4 The learning loop

It extends the factory's lessons; it does not copy them.

1. **Corrections are recorded.** Every fix round that turned a check from fail to pass records the failure's cause, the paths it touched (its area: the longest common folder of the changed files, at most three levels) and what fixed it.
2. **Verification lessons.** The verification reviewer may submit up to three lessons, each with a cause (`verification_submit_review`). They go through `cleanLessons` and the factory's rules unchanged: kept only from trusted work with no untrusted commenter (`untrustedCommenters`), listed first, in briefs after `LESSON_BRIEF_DELAY_MS`, and none while the project's `learnFromReviews` is off. They are stored in the fork's file with their cause and area, as `VerificationLesson`.
3. **They reach later builds.** Factory builders and reviewers get them after the factory's own lessons in their briefs (one call site in `factory/lessons.ts`, at most 5 of 20 places). Agent sessions of a project in verification mode get the lessons for their project in their system prompt (the existing `withDecisionGuidance` call site passes the session). Lessons whose area matches nothing the session is asked about are still included; area only orders them.
4. **Each lesson is measured.** For a lesson with cause *c* and area *a*: *before* = failures with cause *c* in runs touching *a*, per 10 such runs, over the 30 days before it entered briefs; *after* = the same since. A lesson's verdict is decided in this order:
   - fewer than 3 failures with cause *c* in the *before* window (a zero baseline included): **not measurable**;
   - fewer than 10 runs after: **too early**;
   - *after* at or above 0.8 × *before*: **no effect**;
   - otherwise: **reduces**.

   Only a verification lesson whose verdict is no effect is **retired**: out of the briefs, kept in the record, restorable on the page. A lesson that isn't measurable is never retired for having no effect, and stays in the briefs. Factory lessons have no cause, so they are measured by what the factory already stores: how often reviewers recorded the same lesson key again after it entered briefs (`times`, `lastSeenAt`). A factory lesson without effect is flagged "no effect" on the page with the factory's own Forget beside it; it is never forgotten automatically, because Forget is final.
5. **Code before more prompt text.** When a cause recurs three times in 30 days in one area, or a lesson is retired for having no effect, the page and the project's inbox propose a code check: an issue text written by code (the cause, the runs, the corrections, the files) with a **File issue** button. In a factory project the factory builds it like any issue, and its pull request is verified like any other. When that pull request merges, the related lessons are marked `replaced_by_check` and leave the briefs. Nothing is filed without a person's click (it adds work and spends budget).

### 3.5 The Verification page

A lazy route, `/dashboard/verification`, opened from a second row under the Dashboard entry in the sidebar (drawn by the fork's `nav-row.tsx`). It is grouped by project like the Dashboard, with the same project lines, folding and "Show more". Its charts reuse the Dashboard's SVG trend chart (`trend-chart.tsx`), so no chart library is added, and all of it loads with the route, never in the entry chunk. The figures in the sketch are made up, to show the layout.

```
Dashboard
  Verification                         [7d | 30d | 90d]   [All projects ▾]
──────────────────────────────────────────────────────────────────────────
 All projects   First pass 62% ▲   Time to verified 41m (p90 2h10m)
                Cost per verified $1.84   Fix rounds 0.6   Reuse 48%
                Flaky 3%   Overrides 2   Escapes 1 of 37 merges
                [trend: first pass, time to verified, cost — per day]
──────────────────────────────────────────────────────────────────────────
▾ codeharden    Mode: on    Open: 2 running · 1 needs you · 1 failed
    Open items      #131 needs you: protected paths   [Open PR] [Accept…]
                    #128 failed after 2 rounds: test_failure  [Runs]
    Stages          where PRs stop:  stage 0 ▇▇ 4 · stage 1 ▇▇▇▇ 9 · stage 2 ▇▇▇ 6
    Most failing    ci/test_failure 9 · review/criterion_unmet 5 · ui_evidence 4
    Slowest         ci p50 7m p90 14m · review p50 9m p90 22m · audit 40s
    Causes          [trend per cause, top five]
    Flaky tests     apps/server/test/x.test.ts  3 in 14 days  [Propose check]
    Lessons         "Add a changelog fragment…"  before 2.1 → after 0.4 per 10 runs  ✓
                    "Run lint before…"          before 1.0 → after 1.1  retired  [Restore]
                    factory: "…"                recorded again 3 times  no effect  [Forget]
    Proposed checks missing_ui_evidence in apps/web, 3 in 30 days  [File issue]
    Factory vs verification   first pass 71% vs 58% · cost per merge $2.10 vs $1.84
▸ other-project Mode: off   (on request only)   2 runs this week
```

A row opens a pull request's runs: each head, each check with its time, cost, result, cause, reused-from and who fixed it. Every figure says in its tooltip what it counts and over which window. Empty, loading and error states as on the Dashboard.

## 4. Contracts

New files `packages/contracts/src/harden-verification.ts` (records) and `harden-verification-api.ts` (settings, routes, page, tools), each with JSDoc and a round-trip test. Fields:

- `VerificationCheckName`: `MergeCheckName` values plus `local_tests`.
- `VerificationStage`: `0 | 1 | 2 | 3`.
- `VerificationCause`: the list in section 3.3.
- `VerificationActor`: `kind` (`code` | `ci` | `model` | `person`), `provider?`, `model?`, `sessionId?`, `crossProvider?`.
- `VerificationRun`: `id`, `projectId`, `prNumber`, `headSha`, `diffKey` (nullable), `trigger` (`mode` | `request` | `push` | `full` | `retry`), `requestedBy` (`kind`: `mode` | `pm` | `person`; `sessionId?`), `prSession` (`sessionId` nullable, `startedBy` kind nullable), `full` (no reuse), `previousRunId` (nullable), `state` (section 3.1), `startedAt`, `finishedAt` (nullable).
- `VerificationCheckResult`: `id`, `runId`, `projectId`, `prNumber`, `headSha`, `check`, `stage`, `state` (`MergeCheckState`), `escalate`, `detail` (≤ 500), `cause` (nullable), `startedAt`, `finishedAt`, `durationMs`, `costUsd` (nullable), `tokens` (nullable), `inputKey`, `checkVersion`, `reused` (`{ fromRunId, inputKey }` or null), `flaky`, `flakyItems` (≤ 20 names), `auditSkipped` (the reason, or null; `security` only), `actor`.
- `VerificationFixRound`: `id`, `runId`, `prNumber`, `round`, `failures` (`{ check, cause }[]`), `fixer` (`kind`: `owning_session` | `fixer_session` | `person` | `none`; `sessionId?`, `provider?`, `model?`), `startedAt`, `finishedAt` (nullable), `outcome` (`pushed` | `no_change` | `gave_up` | `stopped`, nullable), `newHead` (nullable), `turnedGreen` (check names), `costUsd` (nullable).
- `VerificationOverride`: `id`, `projectId`, `prNumber`, `headSha`, `kind` (`accept` | `acknowledge` | `merged_unverified`), `checks`, `reason` (≤ 500), `at`.
- `VerificationEscape`: `id`, `projectId`, `prNumber`, `mergeSha`, `source` (`revert` | `issue` | `person`), `ref` (PR or issue number, nullable), `shouldHaveCaught` (`VerificationCheckName` | `unknown`), `cause`, `note` (≤ 500), `at`.
- `VerificationLesson`: `id`, `projectId`, `text` (≤ `LESSON_MAX`), `key` (`lessonKey`), `cause`, `area` (nullable), `runId`, `prNumber`, `reviewerProvider` (nullable), `times`, `state` (`listed` | `in_briefs` | `retired` | `restored` | `replaced_by_check`), `createdAt`, `lastSeenAt`, `changedAt` (nullable), `replacedBy` (`{ issue, pr }`, nullable).
- `VerificationRecord`: discriminated union on `kind` over the kinds in section 3.3, each `{ seq, at, projectId, kind, payload }` with the payloads above (`mode.changed`: `{ mode, by: "person" }`; `flaky.recorded`: `{ check, items, runId }`).
- `VerificationReviewSubmission`: `ReviewVerdictSubmission` extended with `findings` (≤ 20 of `{ cause, path?, text ≤ 500 }`) and `lessons` as `{ text, cause }[]` (cleaned like the factory's).
- `VerificationProjectSettings`: `mode` (default `false`), `localTests` (`{ test, testRelated, confirmedAt }`, all nullable, default null), `ciCauseNames` (record of cause to job-name words, defaults above), `ciChecks` (`{ names, source: merged_prs | person, confirmedAt }`: the names that count as CI, section 3.2; filled by code once from merged pull requests, or confirmed by a person), `waitForReviewMinutes` (default 10), `stallMinutes` (default 30), `ciPendingMinutes` (default 120).
- `VerificationSettingsFile`: `version`, `projects` (record by project id).
- `VerifyPullRequestInput`: `number` (positive int), `reason?` (≤ 200). `GetVerificationInput`: `number`.
- `VerificationMeasures`: the measures of section 3.3, each nullable when its denominator is 0. `VerificationProjectView`: `projectId`, `mode`, `measures`, `series` (per day), `stages`, `failingChecks`, `slowestChecks`, `causes`, `flaky`, `lessons` (with `VerificationLessonEffect`: `origin` `verification` | `factory`, `before` and `after` `{ runs, failures, per10 }`, `verdict` `reduces` | `no_effect` | `too_early` | `not_measurable`), `proposals`, `open` (runs not finished, needs-you, failed). `VerificationPage`: `days`, `all` (measures and series), `projects`.
- Runner protocol, for a sandboxed project's test job (phase 4):
  - `HardenVerifyStartCommand`: `sessionId`, `jobId`, `kind` (`test` | `testRelated`), `command` (from the confirmed settings only), `files` (≤ 500 paths, for `testRelated`), `headSha`, `timeoutMs`.
  - `HardenVerifyStatusCommand` and `HardenVerifyStopCommand`: `sessionId`, `jobId`.
  - `HardenVerifyJobState`: `jobId`, `state` (`running` | `passed` | `failed` | `timed_out` | `stopped`), `exitCode` (nullable), `failedFiles` (≤ 50), `logTail` (≤ 40 lines, secrets masked), `durationMs`.
- Requests: `VerificationSettingsPatch` (`mode?`; `localTests?` only with `confirm: true`), `VerificationAcceptRequest` (`prNumber`, `headSha`, `reason`), `VerificationEscapeRequest`, `VerificationLessonAction` (`retire` | `restore`).

Routes, all inside the fork's `hardenDashboardRoutes` under `/api/harden/dashboard/verification/`: `GET /?days=` (the page), `GET /projects/:id/prs/:n` (a PR's runs), `GET|PATCH /projects/:id/settings` (local test commands this computer only), `POST /projects/:id/prs/:n/verify`, `POST /accept` (this computer only), `POST /escapes`, `POST /lessons/:id/:action`.

## 5. Upstream touch points

Everything else is in fork files. The server's routes, service start and stop ride on the Dashboard's existing route factory and `stopHardenDashboard` (fork files); the sidebar row, the PM switch and the web client's calls ride on the fork's existing `nav-row.tsx`, `bar.tsx` and `harden-dashboard-api.ts`, whose call sites are registered already.

| # | Upstream file | The change | New or changed `CALL_SITES` entry | Phase |
|---|---|---|---|---|
| 1 | `packages/contracts/src/index.ts` | `export * from "./harden-verification"` and `"./harden-verification-api"` | new | 1 |
| 2 | `apps/server/src/mcp/tools/index.ts` | `...hardenVerificationTools` in `allTools` (the two PM tools and the reviewer's submit tool) | new | 2 |
| 3 | `apps/web/src/router.tsx` | the lazy route `/dashboard/verification` | new | 3 |
| 4 | `apps/server/src/services/factory/lessons.ts` | `lessonsInBriefs` appends the verification lessons in force (at most 5) | new | 5 |
| 5 | `apps/server/src/services/sessions/launcher.ts` | the existing `withDecisionGuidance(...)` call passes `session` as a fourth argument, so agent sessions of a project in verification mode get its lessons | changed (pattern widened) | 5 |
| 6 | `apps/runner/src/commands.ts` | `case "harden.verify.start"`, `"harden.verify.status"` and `"harden.verify.stop"` hand off to `executeHardenVerify`, as `harden.preview.*` hands off to `executeHardenPreview` | new | 4 |

**Five new call sites and one changed.** No new `ALLOWED` entry: nothing here names an upstream identity value. Each phase adds its entries in the same pull request.

## 6. Storage

**No migration.** Nothing is added to upstream's `codeden.db`, to `apps/server/src/db/schema-*.ts` or to `apps/server/drizzle/`, so upstream's migration chain (`apps/server/test/migration-chain.test.ts`) is untouched. The record is a separate SQLite file in the server's home, `<home>/harden-verification.db`, which Drizzle never sees.

**How the file is made and versioned.** The mechanism is the compute ledger's, reused, not a new one. The compute ledger is the fork's only database file today (`apps/server/src/harden/sandboxes/ledger-db.ts`, `ComputeLedgerDb.open()`; cloud sandboxes decision 15). Its steps, applied to the new file:

1. The file is opened with `node:sqlite`'s `DatabaseSync` when the verification service first needs it, not at server start.
2. If the file has tables but no `meta` table, it belongs to something else and is refused.
3. Otherwise the schema version is read from `meta` (`key = 'schema'`). A version newer than this build's `SCHEMA_VERSION` is refused, and the file is left untouched.
4. The schema is a fixed list of `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` statements, run every time the file is opened. Then `meta.schema` is set to this build's version.
5. The file is set to mode 0600.
6. A marker file, `<home>/harden-verification-record.json`, is written when the record is first made. This is the ledger's `harden-sandboxes-ledger.json` rule: if the record file is gone but the marker exists, the record is reported missing rather than silently restarted empty.

A later schema version adds tables or columns with the same "if not exists" statements, plus `ALTER TABLE … ADD COLUMN` guarded by a check against `PRAGMA table_info`. It never rewrites rows. Like the ledger, a refused, missing or unreadable record isn't replaced automatically. Verification starts no new run and leaves every status it posted at `pending`; it never turns one green. The Verification page says why and offers **Start a new record**, a person's action that sets the old file aside as `.set-aside-<time>`. The fix-round limit is counted from the record, so a silent fresh start would reset it. That is why the ledger's refusal is used here rather than the Dashboard's automatic restart.

**Tables, and what can be rebuilt from what.**

- `records` (`seq` autoincrement, `project_id`, `pr_number`, `run_id`, `kind`, `at`, `data` JSON) is the source of truth. Rows are only ever appended: never updated, deleted or pruned, as with upstream's `events` table (DESIGN.md §6).
- `runs`, `checks`, `lessons` and `reuse_index` are projections. Each is written in the same transaction as the `records` row that changes it. `rebuild()` empties them and replays `records` in `seq` order, and a phase 1 test checks that the replay gives the same rows as the live projections. This is upstream's rule ("projections in the same transaction, rebuilt from the log") applied inside the fork's file, with `records` as the log.
- `records` itself can't be rebuilt from upstream's event log. That log holds what GitHub and the sessions reported (`pr.*`, `session.updated`, usage), but not check durations, input keys, reuse, causes, fixers or overrides. So upstream's log is never the source of verification facts. It is read only as input: which session opened which pull request, PR state, and session cost through the usage ledger, the same way the scorecard (`item-cost.ts`) reads it. Upstream's log is never written to, so upstream's own projections can't be affected.

**How this compares with the Dashboard.** The Dashboard does not use SQLite. It keeps settings, cached assessments and daily snapshots of its counts in a JSON file, `<home>/harden-dashboard.json` (`apps/server/src/harden/dashboard/store.ts`). It rebuilds past days by replaying upstream's event log (`history.ts`). An unreadable file is set aside as `.corrupt-<time>` and started empty, and snapshots are kept for at most 120 days (`SNAPSHOT_DAYS_KEPT`). That fits the Dashboard because everything it counts can be told again from upstream's log. Verification records can't be, they grow with every run, and they need to be queried by check, cause and window. A rewritten JSON file can't be appended to and isn't meant for those queries. So verification follows the ledger's way of storing data, not the Dashboard's.

Settings and the confirmed local test commands are small and are replaced as a whole, so they go into `<home>/harden-verification.json`, written with `writeJsonAtomic`, like the Dashboard's own settings file.

*Why not upstream's `events` table:* a new event type would mean changing `EventEnvelope` in `packages/contracts/src/events.ts` and the projector, and every UI client would receive and parse events it doesn't know. That adds three upstream touch points and a risk on every sync. Measures are computed on read with SQL over `runs` and `checks` (a few thousand rows per project per year) and cached for a minute. No daily snapshot is needed, because the record is never pruned. Upstream has no database backup, so neither file is part of one, as with the ledger.

## 7. Failure modes

| Situation | What happens |
|---|---|
| The server restarts mid-verification | Runs are in the file, so on start every `running` run is picked up: stage 0 is recomputed, a local job whose result was never written runs again, a stored verdict is used, and a reviewer session that was interrupted is resumed or, if it can't be, replaced by a fresh one (recorded as `reviewer_stalled`, no round used). |
| The runner restarts | Its sessions come back `interrupted`; the stall rule below covers them. Test jobs on this computer run in the server's process tree and are unaffected. A test job in a sandbox whose runner restarted has no result recorded, so it runs again once the session's runner answers. |
| A push during the review | The run for the old head ends `superseded`; the reviewer is not stopped, its verdict is stored for the head it was asked about, and the new head's run reuses it as the base of a delta review (section 3.2), in the same session when it is still open. |
| A stalled reviewer | No verdict after `stallMinutes` while the session is idle: one nudge (the factory's wording). Another `stallMinutes`: the session is stopped and a fresh reviewer starts, on another provider when one is available. A second stall: `review` needs a person, cause `reviewer_stalled`; no fix round is used. |
| CI missing, skipped or stuck | No CI reported: the factory's rule (`requireCi`, the start timeout, then "CI never started", which goes to a person without a round). Only checks named in `ciChecks` count, and every listed check must succeed unless GitHub reports it `skipped`. An unrelated success never passes `ci`. A listed check that never reported keeps `ci` pending, then goes to a person. An empty list counts only names a person confirmed. All listed checks skipped with `requireCi` off: `ci` is `skipped`, recorded and named, never a test result. Still pending after `ciPendingMinutes`: to a person (`ci_stuck`). The verification's own status is never counted as CI. A draft is not verified until it is ready. |
| The same pull request verified twice | One active run per project and pull request, enforced in the `runs` projection (a unique index on active runs) and in the service's queue: a second trigger for the same head joins the active run; one for another head supersedes it. |
| Closed or merged during a run | The run ends `abandoned`; a merge while not passed is recorded as `merged_unverified` (an override). |
| GitHub errors or rate limits | Reads back off with the factory port's limits; three failed passes end the run `error`, retried on the next pass; the status is left `pending`, never set to success. |
| The mode switched off mid-run | The run finishes and reports; no new fix round starts. |
| The record file is missing, unreadable, foreign or newer | No new run starts and no status turns green; existing statuses stay `pending`; the page names the cause and offers **Start a new record** (section 6). |

## 8. Cost

Model calls per pull request, with R the cost of one whole review session:

| Path | Without reuse | With this design |
|---|---|---|
| Passes first time | 1 review (R) | R |
| One fix round | 2 whole reviews + 1 fix turn | R + 1 delta review (about 0.3–0.5 R, by the delta's size) + 1 fix turn |
| Two fix rounds | 3R + 2 fix turns | R + 2 delta reviews + 2 fix turns |
| Protected paths or oversize | R (review, then escalation) | 0 (stopped in stage 0) |
| Push that only merges the default branch in | R | 0 (`diffKey` unchanged) |
| On request | R | R, reused on a later request for an unchanged change |

Waiting for the verdict before a fix round removes rounds that would carry only CI's failures and then a second one for the review's. The PM is woken only for requests and for `needs_person` (one short message each). Measures, causes, effects and proposals are code: no model calls. Lessons add at most 5 × 300 characters to a brief. Not model cost: the one CI re-run of failed jobs per head (CI minutes) and the optional local tests (this computer's time, or the sandbox's compute time, which is billed for a cloud sandbox; `testRelated` takes seconds where `test` takes minutes, and the full run still happens once per green result).

The figures above are relative; the page's cost per verified PR is the measured answer, and the comparison of first-time and reuse paths is shown there once there is data.

## 9. Build plan

Each phase is one pull request under about 1,500 lines, with its `CALL_SITES` entries, a docs update (a user page, and the verification overview once it is on `harden`) and a changelog fragment.

**Phase 1: records and contracts.** Contracts of section 4 (records and settings); `harden-verification.db` with `records`, projections, `rebuild()`, schema version and the corrupt-file path; the measures as pure functions over rows; the settings file. No behaviour, no UI. Call site 1.
*Accepted when:* records append and project in one transaction; a rebuild equals the live projections; measures match hand-computed values on a fixture; nothing else in the app changes.
*Tests:* contracts round trips; store append and rebuild equality; a newer schema, a foreign file, an unreadable file and a missing file with the marker present are each refused, and **Start a new record** sets the old one aside; a schema upgrade keeps every row; one test per measure formula, including empty denominators.

**Phase 2: verification mode and the on-request path.** The service, `qualifies`, stages 0 to 2 without reuse (every run full), the reviewer session and its submit tool, fix rounds, the commit status, causes, overrides and `merged_unverified`, escapes from reverts, the two PM tools, the switch in the PM strip, the settings route, the inbox item. Call site 2.
*Accepted when:* with the mode on, a PR from a user-started session gets the status, a review by another session, the checks recorded, a fix round with both CI's and the review's failures, and needs a person when the rounds run out; with it off, `verify_pull_request` verifies once and reports to the PM; a sync PR is refused and a factory PR is answered with the factory's own checks; no MCP tool can change the mode. This is the largest phase: should it pass the size limit, the reviewer's brief and the fix prompts are trimmed to the factory's own texts, imported rather than copied.
*Tests:*
- `qualifies` and the ownership test, each case with its own outcome:
  - an owned PR from a `user`, `pm`, `orchestrator` or `automation` session, open, ready, into the default branch: qualifies;
  - a factory item's PR: doesn't qualify; on request, answered with the factory's own checks;
  - a sync PR: doesn't qualify; on request, refused with the reason;
  - a draft, or a PR into another base: doesn't qualify (a draft does once it is marked ready);
  - a fork's PR whose head branch has a session's branch name, a PR in this repository with a session's branch name by an author who isn't trusted, and a head that isn't the session's own tip: each fails ownership and is an outside pull request (never automatic; on request, under the outside rules).
- An outside pull request's reviewer: started idle in a sandbox at `read_only`; no message sent before its place is read as a sandbox; the read-only brief; stopped, with no message sent, when its place is this computer; no review session and `review` to a person when no sandbox is set up. `withSkippedAudit`: each branch, and the same outcome as `evaluateChecks` otherwise.
- `ci`: ignores a pending `CodeHarden verification` status of its own (and passes on the listed CI's success), while the Dashboard's merge rule still sees that status as running; an unrelated success with no listed check started is `none`, then "CI never started" after the start timeout; a listed success plus a pending check is pending; a listed success plus a listed check that never reported is pending, then a person; a listed success plus a listed check reported `skipped` passes; all listed checks skipped is `none`, and with `requireCi` off a full run without local tests goes to a person; the list is filled from merged pull requests' heads, and an empty list counts only confirmed names; CI pending past `ciPendingMinutes` goes to a person.
- The write gate: restart recovery sends no continue message to an outside reviewer whose place isn't a confirmed sandbox (or that has no placement record), and fails it instead of resuming it on the home runner.
- The run's state machine with a scripted GitHub port and sessions (the factory test env's pattern): push during review, the same PR twice, stall then fresh reviewer then a person, CI missing and all-skipped, round limit, closed mid-run; the tool's refusals; cause mapping.

**Phase 3: the Verification page.** The page route, the per-project view, the trend, open items, accept and escape actions, escapes from `regression` issues, the Dashboard's acknowledgements recorded, the sidebar row, the mock client's scenario. Call site 3.
*Accepted when:* the page shows section 3.5 per project from real records, loads only with its route, and accept is refused from another device.
*Tests:* the page route's response shape; the web page's empty, loading, error and data states; the entry-chunk test unchanged.

**Phase 4: faster reruns.** Input keys, the reuse table, delta reviews, the "never green from reuse" rule with the full run, the local test commands and their confirmation, the runner's `harden.verify.*` for sandboxed projects (`apps/runner/src/harden/verify.ts`, call site 6), flaky retries for local tests and CI.
*Accepted when:* a push that only merges the default branch in costs no review; a push of new commits gets a delta review and, with a confirmed local test command, `testRelated`; the status turns green only after the full run on that head, whose test result is `test` with a confirmed command and CI's full result without one (then `local_tests` is `skipped`); a flaky pass is recorded and shown.
*Tests:* the reuse rule, one case per row and per "never reused" condition; descendant detection; the full-run rule; the flaky retry recording; local test settings written only with `confirm: true` from this computer; in a sandboxed project, the job is sent to the runner of the review session with only the stored commands, and an answer about another job or from another runner is ignored (a scripted runner port, as the dev preview's sandbox tests do; plus one runner test of `harden.verify.*`).

**Phase 5: the learning loop.** Corrections, verification lessons with causes, briefs and system prompts, the effect measure, retirement and restore, factory lessons flagged, code-check proposals and **File issue**. Call sites 4 and 5.
*Accepted when:* a lesson enters briefs a day after it is recorded, only from trusted work and only with `learnFromReviews` on; its before and after figures show on the page; one without effect is retired; a cause repeated three times in an area is proposed as a check.
*Tests:* the effect formula and the retire threshold, including a zero or small baseline (fewer than 3 failures before) that is "not measurable" and never retired, and the order of the verdicts; brief composition (caps, delay, trust, the switch); the proposal threshold.

## 10. Decisions for the owner

**Decided by the owner, 2026-12-06:**

- **Decision 1. Pull requests from automations are verified**, the same as the others, while the project is in software factory or dark factory mode. Upstream sync pull requests still never qualify (section 3.1).
- **Decision 2. In a sandboxed project, the test jobs run in the sandbox**, through the runner, as the dev preview's commands already do (section 3.2, call site 6), never on this computer. A project on this computer runs them in a worktree of the head. Either way they are opt-in per project and off by default, and run only for a head that passes the ownership test (section 3.1). The other option, skipping them in sandboxed projects and relying on CI alone, was set aside.
- **Decision 3. One automatic CI re-run of failed jobs per head: on.**
- **Decision 4. The `CodeHarden verification` status is not required on `harden` yet.** Decide after 30 days of first-pass and escape figures on the page.
- **Decision 5. The record is a separate fork database file**, `<home>/harden-verification.db`, made and versioned as the compute ledger is (section 6). The alternatives that were set aside: a JSON file like the Dashboard's (rewritten whole and bounded, so old records would be dropped), upstream's `events` table (three more upstream touch points), and a Drizzle migration in `codeden.db` (it would sit in upstream's migration chain).

Nothing is left open.
