# How CodeHarden verifies changes, syncs, releases and updates

This page is the one overview of what CodeHarden checks before a change counts as done, before upstream code is merged, before a release ships and before an update replaces what runs on your machine. It describes the code on the working branch `harden`, says for every check who enforces it, and links to the page that has the details instead of repeating them.

It covers four systems:

- **Upstream syncs**: how changes from upstream CodeDen reach `harden` ([The 48-hour quarantine](codeharden-sync-cooldown.md)).
- **Pull requests**: everything else that reaches `harden`, by hand, from the software factory or from the Dashboard ([The software factory](software-factory.md), [The factory loop](factory-loop.md), [The Dashboard](codeharden-dashboard.md)).
- **Releases**: the release commit and tag, the npm package and the desktop installers ([Releasing CodeHarden](codeharden-release.md), [the desktop installers](codeharden-desktop-release.md), [npm by hand](codeharden-npm-release.md)).
- **Updates**: how an installed CodeHarden takes a new version ([The desktop app](desktop.md), [Reference](reference.md)).

The first half is organised by six principles. Each has three parts: **In place** (what the code does today), **Not in place** (what that principle does not cover today) and **Planned** (proposed and approved work; the [Roadmap](#roadmap) has each item's status). [Planned: how verification runs, is measured and improves](#planned-how-verification-runs-is-measured-and-improves) sets what happens today beside proposals for the order of checks, reruns, measures, learning, a Verification page and a verification mode. The last part, [Reference: every check by phase](#reference-every-check-by-phase), lists every check in the order a change meets it.

## Who enforces a check

| Label | Meaning |
|---|---|
| **Code** | A script, a workflow or a test refuses by itself. The file is named. |
| **Prompt** | An agent's instructions say to do it. An agent can read an instruction and still not follow it. |
| **Person** | The owner or a maintainer decides or does it. |
| **GitHub setting** | A setting of the repository on GitHub (an environment, a ruleset, code scanning). It lives outside this repository, so this page can say what the code expects of it, not whether it is switched on today. |

## At a glance

| Principle | In place | Not in place | Planned |
|---|---|---|---|
| [1. Done means proven](#1-done-means-proven) | CI's "CI result" gate, a required check on `harden`; the factory's test, test-result and screenshot checks; the sync merge needs every check passed; the release and tarball checks | Tests skip drafts, pushes and the release path; no evidence rule outside the factory | Evidence for every code pull request; tests on the release commit |
| [2. Use it the way a person would](#2-use-it-the-way-a-person-would) | CI installs and starts the packed CLI; the desktop workflow starts the macOS, Linux and Windows apps and requires each to stop; the self-update test; factory screenshots; the published npm package installed and run after a publish; the nightly end-to-end run | End-to-end suites only nightly, after a merge; the `.deb` and the macOS `.zip` files not started | A feature map |
| [3. The builder does not grade its own work](#3-the-builder-does-not-grade-its-own-work) | A factory reviewer on another provider; two separate sync reviews; code scanning; the Dashboard rebuilds what it shows before a merge | The review can fall back to the builder's provider; review outside the factory is a practice; labels don't record who set them | Wait for another provider on sensitive paths; an automatic review of sensitive changes as a check |
| [4. Irreversible steps get a person or a hard block](#4-irreversible-steps-get-a-person-or-a-hard-block) | Refusals in front of every one-way step; the owner's yes, approvals and second factors; `setup-fork.sh` reports which checks are required | The owner's yes and who set a label aren't checked in code; the quarantine status is not a required check, so it blocks nothing | "Sync quarantine" as a required check on `harden`; a checkable record of the owner's yes |
| [5. Every correction becomes a check](#5-every-correction-becomes-a-check) | The drift guard; workflow-shape, prompt-pinning and migration tests; hook tests; regression tests; the classifier comparison in CI; the docs guard | Some standing rules are still only written instructions | More rules moved into tests |
| [6. Code before model calls](#6-code-before-model-calls) | The quarantine, the merge and release rules, the classifier, most factory and Dashboard checks, and `sync-review.sh`'s mechanical review steps are code; model verdicts are fenced by code | The sync reviews still use model prompts to judge the change | Code first for new checks |

## Roadmap

This table is the single place for the status of planned work; the sections below say what an item is and point here instead of repeating its status.

| Item | Principle | Order | Status | Tracked in |
|---|---|---|---|---|
| Check the published npm package after a publish | 1 | 1 | done | #105, PR #113 |
| `setup-fork.sh` reports whether the required checks are set on the working branch | 4 | 1 | done | #106, PR #115 |
| CI fails when a classifier change loosens a verdict against the base branch | 6 | 1 | done | #107, PR #116 |
| Docs guard: fails on text that describes removed behaviour (`scripts/harden/removed-behaviour-docs.test.mjs`, see [principle 5](#5-every-correction-becomes-a-check)) | 5 | 2 | done | #108, PR #121 |
| One script for the mechanical steps of the sync reviews | 6 | 2 | done | #109, PR #123 |
| Start-and-quit check for the Windows and Linux installers | 2 | 2 | done | #110, PR #117 |
| Scheduled end-to-end run on the working branch | 2 | 2 | done | #111, PR #125 |
| Design: verification mode, verification records, Verification page, learning loop | 1, 3, 5 | 3 | done | [the design](codeharden-verification-design.md), PR #114 |
| Verification phase 1: records and contracts (the record file, its projections and rebuild, the measures, the settings file; no behaviour or UI yet) | 1, 5 | 4 | done | #118, PR #120 |
| Verification phase 2a: verification mode's core run and the on-request path (the switch on the PM strip, `verify_pull_request` and `get_verification`, fix rounds, the `CodeHarden verification` status, recording from the first run; [Verification mode](codeharden-verification-mode.md)) | 3 | 4 | done | #133 |
| Verification phase 2b: preflight, outside review tools and the late-alert run ([Verification mode](codeharden-verification-mode.md)) | 3 | 4 | done | #144 |
| Verification phase 3a: the Verification page under Dashboard, by project (measures, trend, open items, accept, escapes from `regression` issues and by a person, the Dashboard's acknowledgements recorded; [The Verification page](codeharden-verification-page.md)) | 1 | 5 | done | #154 |
| Verification phase 3b: the factory's work and process records on the page, fix-forward escapes, the waiting and per-class measures, and the page's remaining headings, with the outside tools confirmed from a list ([The Verification page](codeharden-verification-page.md)) | 1, 5 | 5 | done | #159 |
| Faster reruns, phase 4a: the review reused when what it judged didn't change, delta reviews of new commits, the late-alert run without a review, every other check on the final head ([Verification mode](codeharden-verification-mode.md#reruns-what-a-new-run-reuses)) | 6 | 6 | done | [the design, phase 4a](codeharden-verification-design.md#9-build-plan) |
| Faster reruns, phase 4b: local test commands (`test`, `testRelated`) on this computer and in sandboxes, flaky retries, audit reuse, the reviewer per change class, verified pull requests kept mergeable after a merge, the merge order. Built so far: one re-run of CI's failed jobs per head, a pass on it recorded as flaky ([Verification mode](codeharden-verification-mode.md#reruns-what-a-new-run-reuses)); the reviewer per change class ([Verification mode](codeharden-verification-mode.md#the-reviewer-per-change-class)); the local test commands on this computer and in the review session's sandbox, with one flaky retry of their failing files ([Verification mode](codeharden-verification-mode.md#local-tests)); audit reuse, a stored failure with the same dependency files failing `security` sooner while the head's own audit runs ([Verification mode](codeharden-verification-mode.md#reruns-what-a-new-run-reuses)); verified pull requests kept mergeable after a merge, an update with no fix round for one that now conflicts ([Verification mode](codeharden-verification-mode.md#after-a-merge-keeping-verified-pull-requests-mergeable)); the merge order across verified pull requests, advice on the Verification page ([Verification page](codeharden-verification-page.md)) | 6 | 6 | done | #206, #214 |
| Learning loop: every correction recorded with its cause and measured (lessons into briefs after the promotion rule, the effect measure and retirement, code-check, process-fix and `AGENTS.md` proposals filed by a person; [The learning loop](codeharden-verification-learning.md)) | 5 | 7 | done | phase 5 |
| Verification phase 6: lessons and code checks shared across projects (global lessons a person confirms with **Use in all projects**, measured and retired per project; a merged code check that reduced its cause offered to the other projects' PMs as a proposal written by code, adopted with each project's own issue or declined with a reason, and its adoption counted; no new PM tool; [The learning loop](codeharden-verification-learning.md#across-projects-phase-6)) | 5 | 8 | done | #207 |
| Verification on by default in the factory modes, and all release activity on the Verification page: every check GitHub reports on a head (skipped and missing ones with why), releases step by step, nightly end-to-end runs and upstream syncs, read from GitHub and npm and filled in for the past ([The Verification page](codeharden-verification-page.md#releases-nightly-runs-and-syncs)) | 1 | 9 | done | owner, 2026-12-30 |
| Required status checks on the working branch (a GitHub setting, applied by the owner): branch protection on `harden` requires "CI result", with "Require branches to be up to date" (strict) off; "Sync quarantine" is not required | 1, 4 | 1 | done (CI result) | owner, 2026-12-10 |

## 1. Done means proven

Work is finished only when there is evidence that it works, and the evidence is checked by something other than the claim that it is done.

### In place

**Upstream syncs**

- `scripts/harden/sync-merge.sh` merges a sync only when every check on its head commit has finished and passed (at least one) and GitHub reports it mergeable. **Code.**
- The second review confirms that CI's tests actually ran and passed on every test shard of the exact head commit before it approves (`sync-review.sh facts`, `tests: passed`). **Prompt** (`apps/server/templates/harden-sync/upstream-sync-second-review.md`).

**Pull requests**

- CI (`.github/workflows/ci.yml`) installs, typechecks, lints, runs `pnpm test` on pull requests into `harden` that are ready for review, builds, runs the self-update integration test and installs the packed CLI. The **CI result** job fails when the tests should have run and didn't. **Code.**
- **CI result** is a required status check of `harden` (branch protection, set by the owner on 2026-12-10, with "Require branches to be up to date" off), so GitHub blocks a merge into `harden` until it is green, except for someone who may bypass branch protection. **GitHub setting.**
- The software factory merges its own work only when its merge checks pass (`apps/server/src/services/factory/checks.ts`): `ci` (CI passed), `tests` (test files changed, or the reviewer says none are needed, and the reviewer finds them adequate), `test_results` (a `## Test results` section or attached test output) and `ui_evidence` (screenshots when UI files changed). **Code**, with the reviewer's verdict as input.
- The Dashboard never offers Merge for a pull request with a failed check, checks still running or no passing check (`apps/server/src/harden/dashboard/merge-rule.ts`). **Code.**

**Releases**

- `scripts/harden/release.sh` refuses a release when the tree has changes, when the tag exists, or when what was merged since the last release did not meet the sync rule. **Code.**
- `scripts/harden/npm-release.mjs` builds from a clean checkout of the release tag, packs, and checks the tarball's name, version, command, repository and files, that the bundle was built for this package and `VERSION`, and that its CLI starts and reports both versions. **Code.**
- The release workflow (`.github/workflows/harden-release.yml`) checks that the update files carry the release's version and that the macOS apps are signed, and refuses to publish unless every expected file was built. It publishes the npm package only when it is, byte for byte, the one its packing job made. **Code.**
- Before anything is signed or published, the release workflow runs `pnpm test` on the released commit, split over three machines (its job `unit`), and requires that CI, CodeQL and the end-to-end run passed on that code. **Code.**

**Updates**

- Before an installed CLI switches to a new version, `apps/server/src/services/updates/installer.ts` checks the installed package's name, version and files and runs its `--version`, which must answer with that version. **Code.**

### Not in place

- **Pull requests:** `pnpm test` does not run on a draft, on a pull request into another branch, or on a push to `harden` (what reaches `harden` was tested on its pull request; AGENTS.md, "Checks before a push and in CI"). A documentation-only pull request skips CI's build and tests.
- **Pull requests:** the evidence checks (`test_results`, `ui_evidence`) are factory merge checks: a pull request opened outside the factory has no evidence requirement in code.
- **Releases:** a publish by hand (`publish.sh`) runs no unit tests and doesn't ask whether CI, CodeQL and the end-to-end run passed on the released code. The release workflow does both.

### Planned

- An evidence check for every code pull request (a test-results section or attached output), not only for factory work. *Proposed, not yet approved.*

## 2. Use it the way a person would

The built product is installed and run, not only its tests.

### In place

**Pull requests**

- CI packs the CLI, installs the tarball in an empty folder, runs `doctor`, installs Claude Code support on demand, starts the server, and checks `/api/health`, the page title and the automation templates route (`.github/workflows/ci.yml`). **Code.**
- CI runs the self-update integration test against a local fake npm registry (`apps/cli/test/self-update.integration.test.ts`). **Code.**
- The factory requires screenshots when UI files changed (`ui_evidence`). **Code**, the screenshots made by an agent.
- `pnpm e2e:desktop` (the packaged desktop app) exists and is run by hand. **Person.**

**Every night**

- `pnpm test:slow` (the real-browser and real-process suites) and `pnpm e2e` (Playwright against a real server and runner with the Fake provider) run on `harden` at 07:17 UTC, and when a person starts the workflow (`.github/workflows/harden-e2e.yml`). A red run uploads the Playwright report and traces and opens the issue "Nightly end-to-end run failed" with the failing suites and specs and the run's link, or comments on it when it is already open (never a second one); the next green run comments and closes it. The workflow owns that issue by the label `nightly-e2e`, which only people with triage access can set, so an issue with the same title but without the label is never touched. Read-only, no secrets; only its reporting job may write issues. `scripts/harden/e2e-workflow.test.mjs` holds the workflow to that. **Code**; fixing a failure is a **Person**'s or an agent's.

**Releases**

- `scripts/harden/npm-release.mjs` starts the packed CLI and checks the version it reports; the release workflow also starts the packed package with `npx` until its server answers, before the publish and again from the registry after it (`scripts/harden/release-start-check.sh`). **Code.**
- `apps/desktop/scripts/check-mac-signature.sh` takes the app out of each `.dmg` and checks that its native modules are built for its processor. The one for the machine's own processor it starts as Node.js with its native modules, then as the app itself with the Fake provider until its server and runner answer, and checks that it quits. **Code.**
- Every Mac build fails when the packed app holds a program for another system or architecture (`apps/desktop/scripts/harden-mac-arch.mjs`). **Code.**
- In the release workflow, a dry run and a real run alike, the Linux and Windows apps are started before anything is uploaded (`apps/desktop/scripts/check-linux-launch.sh`, `check-windows-launch.ps1`): on Linux the unpacked app and each `.AppImage`, on Windows the unpacked app and the installer run silently into a temporary folder and the app it installed. Each must answer `/api/health` and, with its install token, `/api/settings`, have a live runner, and then stop within the limit (on Linux on SIGTERM; on Windows the close request first and, since the window closes into the tray, then its process tree is ended, and every process of the app must be gone). **Code** ([What each run starts](codeharden-desktop-release.md#what-each-run-starts)).
- Right after a publish, the release workflow (and `scripts/harden/publish.sh`, by hand) runs `scripts/harden/npm-verify.mjs`: the version must be published and `latest` must point to it, and that version is installed from the public registry into an empty temporary folder and its `--version` must report both versions of the release. It tries again for a while, since the registry can take a minute; when it still fails, the version stays published and the check says so (nothing is rolled back). **Code** ([Publishing to npm by hand](codeharden-npm-release.md), step 6).

**Updates**

- After a CLI update restarts the server, the new version is watched for 90 seconds until it answers `/api/health` with its version; a new version that exits first is rolled back to the previous one (`apps/cli/src/restart.ts`, `apps/server/src/services/updates/app-dir.ts`). **Code.**

### Not in place

- `pnpm e2e`, `pnpm e2e:desktop` and `pnpm test:slow` are not in pull request CI; `pnpm e2e` and `pnpm test:slow` run nightly, after a change has merged, and `pnpm e2e:desktop` only by hand (AGENTS.md, "Commands").
- The `.deb` is not started (it needs a system-wide install), and the macOS `.zip` files are checked for their signatures, not started. On Windows the check requires the app to start and stop cleanly, not to quit by itself on a close request, and the silent uninstall after it is best effort. A quit that only the app's own watchdog completed (exit status 137) is a warning on macOS and Linux, not a failure.
- After a CLI update, only a new version that exits is rolled back. One that keeps running without answering `/api/health` with its version within 90 seconds is no longer watched and stays.
- There is no feature list written from a user's point of view for reviewers and agents to check against.

### Planned

- A user-facing feature map in `docs/`, used by reviewers. *Proposed, not yet approved.*

## 3. The builder does not grade its own work

Review comes from something that did not write the change.

### In place

**Upstream syncs**

- Two separate review sessions: the first builds the sync and proposes (`sync-first-pass`); the second reads the upstream diff on its own before it reads the first review's conclusions, and is the only one that sets `sync-approved`. **Prompt** (`apps/server/templates/harden-sync/`, listed in `packages/contracts/src/harden-sync-automations.ts`).
- Whatever the reviews conclude, `sync-merge.sh` asks the rule again from GitHub's own records before it merges. **Code.**

**Pull requests**

- The factory's reviewer is picked on another provider than the builder's when one is available (`apps/server/src/services/factory/reviewer-choice.ts`), in a fresh session, and each revise round is reviewed again. **Code.**
- Code scanning and a review bot run on pull requests. **GitHub setting** (no workflow file in this repository).
- The Dashboard rebuilds the item before it merges and refuses when the head or the facts it showed changed (`apps/server/src/harden/dashboard/actions.ts`). **Code.**

### Not in place

- **Pull requests:** when the reviewer's provider is unavailable, the default (`reviewerFallback: builder`) reviews on the builder's provider and model in a fresh session ([The software factory](software-factory.md)).
- **Pull requests:** an independent review of a pull request opened outside the factory is a check only when the project is in [verification mode](codeharden-verification-mode.md) or the project manager asks for one (`verify_pull_request`); otherwise it is a working practice.
- **Upstream syncs:** the two reviews may run on the same provider, and nothing checks who applied `sync-approved` ([What is enforced, and what is an instruction](codeharden-sync-cooldown.md#what-is-enforced-and-what-is-an-instruction)).

### Planned

- On security-sensitive paths, wait for a different provider instead of falling back to the builder's. *Proposed, not yet approved.*
- An automatic independent review of every non-factory pull request that touches a protected or sensitive path (the Dashboard's list, `apps/server/src/harden/dashboard/sensitive.ts`), recorded as a check. *Proposed, not yet approved.*

## 4. Irreversible steps get a person or a hard block

A step that can't be taken back either waits for a person or is refused by code. The one-way steps, and what stands in front of each:

| One-way step | What stands in front of it | Enforced by |
|---|---|---|
| Merging a sync into `harden` | The owner's yes in CodeHarden for that pull request and head, asked by the second review; then `scripts/harden/sync-merge.sh merge`, which refuses unless the rule holds for exactly that head, the head's shape is right, no protected path is touched (unless the owner reviewed that head, `--owner-reviewed`) and every check passed, and merges with `--match-head-commit`, never `--admin` | Person, then Code |
| A factory merge into the default branch | Auto-merge is off by default; when on, only trusted work whose every check passed, pinned to its head, within the daily merge limit (`apps/server/src/services/factory/`) | Code |
| A Dashboard merge | The blockers and the acknowledgements, the head and the fingerprint of what was shown, never a sync (`apps/server/src/harden/dashboard/merge-rule.ts`, `actions.ts`) | Person, then Code |
| Tagging a release | `scripts/harden/release.sh`: a clean tree, a new tag, the last release read from `origin`'s tags, upstream's tip as GitHub reports it, the sync rule for everything merged since; one atomic push, never forced | Code, run by a person |
| Publishing a release: npm, the signed installers, the GitHub release | The release workflow, started when the owner's words ask for that release (an instruction; nothing checks who asked). Before any job can sign or publish: the run is on `harden`, the environment `release` admits `harden` alone, the tag's commit is on `harden`, `VERSION` is the tag's, the version is new, CI, CodeQL and the end-to-end run passed on that code (`scripts/harden/release-gate.mjs`), and the unit tests pass on the tag's commit. Optional: a person's approval with the release code, in a repository that keeps reviewers on the environment | Code, GitHub setting |
| Publishing to npm by hand | `scripts/harden/publish.sh`: a clean checkout of the tag `v<VERSION>`, the tarball checks, the version typed by hand, the person's own npm sign-in and second factor | Person, checked by Code |
| Waiving the quarantine | The "Waive sync quarantine" workflow, which waits for an approval in the environment `sync-waiver` by someone who may waive, and checks the environment is a real gate | GitHub setting, Person, Code |
| Deleting a sandbox or a worktree | Archiving keeps a container or a cloud sandbox whose clone has uncommitted changes, unpushed commits or stashes unless forced (`apps/server/src/execution/clone-check.ts`); a local worktree with uncommitted changes is kept unless forced, and its branch stays (`apps/server/src/services/sessions/worktree-cleanup.ts`) | Code |

### In place

**Upstream syncs**

- No workflow merges a sync: the daily "Upstream sync merge" workflow has no permission to merge and only says which syncs are ready (`.github/workflows/upstream-sync-merge.yml`). **Code.**
- The merge refusals above (`scripts/harden/sync-merge.sh`). **Code.**
- The owner's yes, asked as "Merge sync pull request #n at head <sha>? Yes or no.", and carried out only on that yes. **Prompt** and **Person.**

**Pull requests**

- The factory's merge rules and the Dashboard's blockers and acknowledgements, above. **Code.**

**Releases**

- `release.sh`, the release workflow and `publish.sh`, above. **Code**, started by a **Person.**
- The jobs that hold the signing certificate, npm's trust or the right to write a release run no code of the repository and install nothing; the jobs that build hold no secret (`scripts/harden/release-workflow.test.mjs` keeps it so). **Code**; that only `harden` may use the environment is a **GitHub setting**, which the workflow checks.

**Updates**

- By default an update is offered and installed only when a person presses Update (CLI and desktop); installing in the background is a setting a person switches on. **Code.**

**The working branch's protection**

- `scripts/harden/setup-fork.sh` reports, read only, whether "CI result" and "Sync quarantine" are required status checks on the working branch (by branch protection or a ruleset), whether deleting and force-pushing it are blocked, and any ruleset that targets no branch, and lists what is missing under "Left for you" (`setup-fork-protection.sh`). It changes none of it. **Code**; the protection itself is a **GitHub setting.**

### Not in place

- The owner's yes is given in CodeHarden and carried out with the owner's GitHub sign-in; GitHub can't tell that merge from one an agent made alone, and nothing checks who applied `sync-approved` ([What is enforced, and what is an instruction](codeharden-sync-cooldown.md#what-is-enforced-and-what-is-an-instruction)).
- The "Sync quarantine" status blocks a merge only when it is a required status check of `harden`, and not for someone who may bypass it; today only "CI result" is required ([Requiring the status](codeharden-sync-cooldown.md#requiring-the-status-on-the-working-branch)).
- The release script runs on the owner's machine: a release commit and tag made by hand go around it, and the release workflow and `publish.sh` can't tell such a tag from one `release.sh` made ([Where it is enforced](codeharden-sync-cooldown.md#where-it-is-enforced)).
- Someone with write access can create a GitHub release by hand and attach files to it; what they can't do from another branch is sign with the Developer ID or publish to npm ([The environment](codeharden-release.md#the-environment)).
- What is on `harden` can be released and published on npm without any person having looked at it: `harden` requires "CI result" and no review, its rules don't bind administrators, the release workflow's checks are automatic, npm asks for no second factor when that workflow publishes, and whoever acts with the owner's GitHub sign-in can change the rest ([What it does not check](codeharden-release.md#what-it-does-not-check)).

### Planned

- Make "Sync quarantine" a required status check of `harden` too ("CI result" already is). *Proposed, not yet approved.*
- Record the owner's yes for a sync in a form a script can check, as the waiver already is. *Proposed, not yet approved.*

## 5. Every correction becomes a check

A mistake found once is turned into a test that fails by itself the next time, not into one more line of instructions. [Principle 6](#6-code-before-model-calls) says the same about checks in general: wherever code can decide, code decides.

### In place

All of these run inside `pnpm test`, so in CI on every pull request into `harden` that is ready for review and changes more than documentation (a change to the root `README.md` still runs it), except the classifier comparison, a workflow of its own (below). **Code.**

**Upstream syncs**

- The drift guard, `scripts/harden/upstream-drift.test.mjs`: fails when upstream's identity values come back outside its `ALLOWED` list, when a file in `CALL_SITES` no longer reads the fork's symbol, or when the README loses its credit or names upstream outside `README_ALLOWED`.
- The docs guard, `scripts/harden/removed-behaviour-docs.test.mjs`: fails when a doc (`docs/`, `README.md`, `AGENTS.md`, the sync reviews' prompts) or a comment in the fork's scripts and contracts describes behaviour in its `REMOVED` list (the automatic merge of syncs, a wait after the approval, a workflow that releases after a sync, upstream's `release.yml` as the release path), with the file, the line and what replaced it. A pull request that removes behaviour adds it to the list. It is part of `pnpm test`, so a pull request that changes documentation only doesn't run it; the next one that changes code does.
- Prompt-pinning tests for the two sync reviews (`apps/server/test/harden-sync-automations.test.ts`): the "never" rules, the quarantine rule, step 7, the protected paths as the workflow lists them.
- The sync scripts' own tests against a stub `gh` (`scripts/harden/sync-cooldown.test.mjs`, `sync-merge.test.mjs`, `sync-mirror.test.mjs`, `sync-waiver.test.mjs`, `upstream-eligible.test.mjs`, `upstream-eligible-readme.test.mjs`).

**Pull requests**

- Workflow-shape tests: `scripts/ci-workflows.test.mjs` (when CI runs the tests, the CI result job), `scripts/harden/sync-workflow.test.mjs` (the daily and the hourly workflow), `scripts/harden/desktop-workflow.test.mjs` (triggers, permissions, secrets per system, the approval gate).
- The hook's behaviour (`scripts/harden/pre-push-hook.test.mjs`, `push-checks.test.mjs`).
- The migration chain (`apps/server/test/migration-chain.test.ts`), the web app's entry chunk (`apps/web/test/entry-chunk.test.ts`), the versions kept in step (`packages/contracts/test/schemas.test.ts`, `harden-version.test.ts`), the changelog fragments' format (`scripts/release/changes.test.mjs`) and the brand files matching their source.
- Regression tests added with fixes (AGENTS.md, "Tests: keep them lean").

**Releases**

- `scripts/harden/release.test.mjs`, `release-publish.test.mjs`, `release-gate.test.mjs`, `release-workflow*.test.mjs`, `mac-sign.test.mjs`, `npm-release.test.mjs`, `release-code.test.mjs`, `channel-define.test.mjs`.

**The approval classifier**

- The "Classifier comparison" workflow (`.github/workflows/harden-classifier-compare.yml`) runs on every pull request into `harden` that touches the classifier, the few files it reads, or the harness. The harness (`packages/providers/test/harden-compare/`) judges a committed corpus and generated cases with the base branch's classifier and the head's, and fails on any case the head judges less strictly, unless `allowances.json` names it with a reason ([The classifier comparison check](codeharden-classifier-compare.md)). `scripts/harden/classifier-compare-workflow.test.mjs`, inside `pnpm test`, keeps the workflow's trigger list complete. **Code.**

### Not in place

- Some standing rules live only as written instructions, in AGENTS.md or in the reviewers' prompts: that a looser verdict of the approval classifier is deliberate and reviewed (the comparison check only makes sure it is listed), that docs match the code (the docs guard covers the behaviour it lists), what a pull request's description must contain.

### Planned

- Move further AGENTS.md rules into tests as they are corrected. *Proposed, not yet approved.*

## 6. Code before model calls

Where a check can be decided by code, code decides it. A model's judgement is used only for what code can't decide (reading a diff for intent, whether tests are adequate, a security read), and its verdict is fenced by code checks around it. A script gives the same answer every time and can be tested; an instruction to a model can be read and still skipped. [Principle 5](#5-every-correction-becomes-a-check) turns corrections into checks; this one says those checks are code wherever possible.

### In place

**Decided entirely by code**

- *Upstream syncs:* the 48-hour quarantine and its states (`scripts/harden/upstream-eligible.sh`, `upstream-quarantine.sh`, `sync-cooldown.sh`), the "Sync quarantine" status, the mirror, the merge refusals (`sync-merge.sh`), the waiver's checks (`sync-waiver.sh`), and `sync-review.sh`: listing pending reviews, checking the pull request head, eligibility, protected paths and CI facts, and applying a review label under its rules.
- *Pull requests:* the approval classifier, which decides which commands an agent may run without asking (`packages/providers/src/policy/`); CI and its CI result gate; the factory's `protected_paths`, `size`, `ci`, `test_results` and `ui_evidence` checks and its trust, auto-merge, daily-limit, pause and budget rules; the Dashboard's merge rule, acknowledgements and head and fingerprint pinning; the guards inside `pnpm test`.
- *Releases:* the release-time re-check (`scripts/harden/sync-cooldown-release.sh`), the tarball checks (`npm-release.mjs`), the release workflow's tag, environment, version and test-run checks (`release-gate.mjs`) and, where a person approves, the release code (`release-code.mjs`).
- *Updates:* the package name and repository fixed at build time (`packages/contracts/src/harden-channel.ts`), the checks before switching.

**A model's judgement, fenced by code**

- The factory's review, tests and security verdicts come from a reviewer model, but `checks.ts` accepts an approval only for the current head, fails the tests check when no test file changed unless the reviewer marked tests not needed, and escalates protected paths whatever the verdict.
- A sync approved by the second review still has to pass every refusal of `sync-merge.sh`, and the release asks the rule again.

### Not in place

- The two sync reviews still use model prompts to judge the change. What the reviews fetch and run before a sync exists is kept by instruction ([Where it is enforced](codeharden-sync-cooldown.md#where-it-is-enforced)).
- Which review verdict to choose remains a model judgement.
- Which issues the factory builds and how it splits them are a model's decisions, within the trust rules above.
- The rules listed under principle 5 as written instructions.

### Planned

- A standing rule for new verification work: write the check as code first, and say why whenever a model call is used instead. *Proposed, not yet approved.*
- Review each existing prompt step once and move every mechanical one into a script with a test. *Proposed, not yet approved.*

## Planned: how verification runs, is measured and improves

**Phases 1 to 6 are done (records and contracts; verification mode's core run, preflight and outside review tools, [Verification mode](codeharden-verification-mode.md); the Verification page; the review's reuse and the faster reruns; the learning loop; lessons and checks across projects).** The [Roadmap](#roadmap) has their status, and [the verification design](codeharden-verification-design.md) has the details. Each subsection says what happens today, as the code does it, and then what is proposed.

The build order follows the design's phases: records and contracts first, then verification mode, the Verification page, faster reruns, the learning loop, and lessons and checks across projects.

### A. The order of checks

**Today**

- CI (`.github/workflows/ci.yml`) runs "Detect changes", then three kinds of job side by side, each with its own install: "Typecheck and lint", the test shards "Test (1/3)" to "Test (3/3)", and "Build and install" (build, the self-update test, pack and start), then "CI result". A failing step stops only its own job; a failed shard cancels the other shards.
- `pnpm test` runs Vitest's projects in one shared pool of workers (`vitest.config.ts`); a few process-heavy projects run their files one at a time inside it. In CI each shard runs a share of the files (`--shard`, weighted by `vitest.shards.ts`).
- The factory evaluates its eight merge checks together on every pass (`apps/server/src/services/factory/checks.ts`, called from `verify.ts`). The reviewer starts as soon as the pull request exists and no check has failed or gone to a person yet: it does not wait for CI, so the review and CI usually run at the same time. When a check fails first, the revise round starts without waiting for the review, and a verdict that arrives after the round started joins that round.
- After a revise round's push, CI runs again in full on the new head (a newer push cancels the older run), and the reviewer is asked to review the updated change again as a whole. An approval covers one head; a later head with the same change keeps it, and new commits after an approval are re-checked from the approved head (`approval.ts`, `reviewer.ts`).

**Proposed**

| Stage | Takes | Decided by | What runs |
|---|---|---|---|
| 0 | Seconds | Code | Protected paths, size, what kind of files changed, the drift guard, the changelog fragment, evidence present |
| 1 | Minutes | Code, in parallel jobs | Typecheck, lint, the test projects split across parallel jobs, build, pack and start |
| 2 | Minutes | A model | The independent review and the security read, started as soon as stage 0 passes and run alongside stage 1, so one revise round carries both CI's failures and the review's findings |
| 3 | A person | A person | The one-way steps ([principle 4](#4-irreversible-steps-get-a-person-or-a-hard-block)) |

The cheapest checks come first, everything inside a stage runs in parallel, and a stage 0 failure stops everything after it.

### B. After a failure

**Today**

- CI reruns everything on the new head; nothing is reused between runs except what a cache of the tools keeps.
- In the factory, a revise round asks the reviewer to review the whole updated change again. Only after an approval is a re-check limited to what changed since the approved head.
- In [verification mode](codeharden-verification-mode.md#reruns-what-a-new-run-reuses), a stored review is reused when what it judged didn't change (the same diff key, the same review settings, a verdict that passed in every part), and a head that descends from the reviewed one gets a delta review of the new commits, at most twice in a row. A stored audit failure with the same dependency files and audit command, under 24 hours old, fails `security` sooner. Stage 0, CI, the audit and the alerts still run on every head, so a pass is always the full run of everything else on the final head.
- A test that fails is a failure: `pnpm test` retries nothing and records no test as flaky.

**Proposed: rerun only what the fix can affect, in three layers**

1. **Each check's result is kept with a key**: the content of the files the check reads, plus the check's own version. When neither changed, the result is reused.
2. **Tests**: only the test files that import a changed file, and the packages that depend on a changed package. The installed Vitest (5.1) has this built in (`vitest related <files>` and `--changed`); pnpm can select a changed package together with the packages that depend on it.
3. **Review**: re-review only the diff since the reviewed head, as the factory already does after an approval.

**A safety net, so that accuracy never depends on the affected set being right**: the whole fast suite always runs once on the final head before a merge, and the whole, slow and end-to-end suites run on a schedule.

**Flaky tests**: a failed test is run once more on its own. A test that passes on that retry is recorded as flaky and counted; it is never passed silently.

### C. Record and measure

**Today**

- The factory keeps each item's current merge checks, its revise rounds and its verdict, and its **scorecard** counts, per builder, reviewer and pair: first-pass rate, revise rounds, reverts, spot-checks, cost per merge and time to merge ([The scorecard](software-factory.md#the-scorecard)). **Spot-checks** record how often a person finds a problem in what merged ([Spot-checks](software-factory.md#spot-checks)). These cover factory work only.
- CI's results stay in GitHub's run history; nothing in CodeHarden records them per check.
- The Dashboard keeps daily counts of open pull requests, issues and inbox items ([History and storage](codeharden-dashboard.md#history-and-storage)), not check results.

**Proposed**

- **One append-only verification record per check run**: project, pull request, head, check, stage, result, duration, model cost, reused or run, cause category, and what fixed it. Added to `packages/contracts` first, like every new event.
- **Measures**:
  - first-pass rate;
  - time from a pull request opened to verified;
  - cost per verified pull request;
  - revise rounds per pull request;
  - failures by check and by cause;
  - reuse rate;
  - flaky rate;
  - overrides by a person;
  - escapes (reverts, and bugs found after the merge), the measure of accuracy.

### D. Learning

**Today**

- A factory reviewer can record up to three **lessons** with a verdict; new builders and reviewers get the 20 most recent in their briefs, after a day's wait and only from trusted sources, and a person can forget one ([Lessons](software-factory.md#lessons-the-factory-learns-from-its-reviews)). A lesson is a note in a brief, not a check, and nothing measures whether it reduced the failure it came from.
- Outside the factory, a correction becomes a test when the person fixing it writes one ([principle 5](#5-every-correction-becomes-a-check)).
- [The learning loop](codeharden-verification-learning.md) (phase 5): every verification failure and correction is recorded with a cause set by code. A verification reviewer's lesson from trusted work enters the factory's briefs (at most 5 of the 20 places), the system prompt of agent sessions in verification mode and the verification reviewer's brief a day after it was recorded, while **Learn from reviews** is on. Each is measured against its cause before and after (reduces, no effect, too early, not measurable) and retired by code when it has no effect; a person restores it. A factory lesson recorded again after it entered briefs is flagged "no effect", and only a person forgets it. A cause seen on 3 runs in 30 days in one area is proposed as a code check, a repeated process cause as a process fix, and a lesson that reduced its cause for 60 days as an `AGENTS.md` line; a person files or dismisses each, and when the filed issue's pull request merges, its lessons leave the briefs.

- [Across projects](codeharden-verification-learning.md#across-projects-phase-6) (phase 6, #207): a lesson that reduced its cause, or a cause that recurs in two or more projects, is offered on the Verification page's "All projects" block. It reaches other projects' briefs only after a person on this computer confirms its text, and only where **Learn from reviews** is on; it is measured and retired per project. A merged code check that reduced its cause becomes a proposal written by code from facts, sent to every other project's PM as one message a day at most. Each PM adopts it with its project's own issue (an adopt line code reads), or a person records a decline with its reason; no code is copied between repositories, and the source shows "adopted by N projects, improved in M".

### E. The Verification page

**Today**

- [The Verification page](codeharden-verification-page.md) sits under Dashboard in the sidebar (phase 3a). Per project, from the verification record: the headline measures with their trend, open items (running, needing you, failed) with **Accept…** (this computer only) and **Verify**, the causes that fail most and their trend, the slowest checks, and escapes, including those from trusted authors' `regression` issues. A Dashboard merge with acknowledgements is recorded there as an override.
- Phase 3b adds the factory's work, read from upstream's event log into the record (a run per head, its checks, revise rounds as fix rounds, reverts and spot-check problems as escapes, its lessons), process records (approval waits by kind of command, stops and resumes, conflicts, pushes after ready, builder restarts), fix-forward escape candidates a person confirms or dismisses, and the headings Waiting, Process, Classes, Factory vs verification and Outside review, with the outside tools confirmed from a list of those seen.
- The factory panel still shows the scorecard, lessons and spot-checks for factory work; the Dashboard shows what needs a person now.

**Proposed** (the rest is phase 4 and later)

- The Verification page grouped by project like the Dashboard. Per project:
  - the headline measures, with their trend;
  - where pull requests stop, by stage;
  - the checks that fail most;
  - causes, with their trend;
  - corrections, before and after;
  - the slowest checks;
  - flaky tests;
  - factory work compared with other pull requests.

### F. Verification mode

**Today** (phases 2a, #133, and 2b, #144; [Verification mode](codeharden-verification-mode.md) has the details)

- A **Verification mode** switch on the project manager's strip, usable in the software factory and dark factory modes and on there where nobody chose; a person's choice, off included, is kept ([On by default](codeharden-verification-mode.md#on-by-default)). A person changes it, on the computer running the app, or a manager on their words ([Owner grants](codeharden-owner-grants.md)).
- When on, every pull request a session of the project opened (a person's, the project manager's, the orchestrator's or an automation's), into the default branch, ready for review and owned by that session, goes through the factory's checks, an independent review in a session of its own and fix rounds (up to the factory's `maxFixAttempts`, the fixer chosen by code), reported as the commit status `CodeHarden verification`. It never merges anything. Upstream syncs and factory items keep their own process.
- On or off, the project manager verifies a named pull request once with `verify_pull_request` and reads where it stands with `get_verification`; a pull request from outside the project's sessions is reviewed read-only, in a sandbox only.
- Every run is recorded from the first one: checks with their causes, fix rounds and what turned green, the reviewer's findings, lessons (listed; they reach briefs through [the learning loop](codeharden-verification-learning.md)), merges before verification passed and reverts of verified work.
- Phase 2b (#144): stage 0 runs as a preflight inside `create_pull_request` before anything is pushed (a failure refuses once, a second call with the same change opens anyway); outside review tools a person confirmed have their findings recorded and carried into fix rounds by location only; and a high or critical code scanning alert after a passed run starts a full run on that head, turning the status from success to failure.

### The design point, decided

Most of this part touches upstream code: the factory (`apps/server/src/services/factory/`), the project manager and the sidebar are upstream's. A fork keeps its own code apart, in files of its own, and reaches upstream code through small call sites, which every daily merge from upstream has to keep (the drift guard checks the call sites it knows). [The verification design](codeharden-verification-design.md) decides it: the code lives in fork-only files, reuses the factory's functions by import and reaches upstream code through the few call sites it lists (its section 5), and records in a separate fork database file, with no Drizzle migration (its section 6).

## Reference: every check by phase

The tables name the file that enforces each check. "Code" means the file refuses by itself; see [Who enforces a check](#who-enforces-a-check).

### Upstream syncs

An upstream commit is processed only after it has been on upstream's branch for 48 hours; then it is synced, reviewed twice, merged on the owner's yes and released. [The 48-hour quarantine](codeharden-sync-cooldown.md) has all of it.

| Phase | What is checked | Enforced by | Where |
|---|---|---|---|
| Which commit may be synced | The newest upstream commit that has been on upstream's branch for `QUARANTINE_HOURS` (48), counted from when GitHub recorded the update of the branch that brought it, not from the commit's own dates. Only ordinary updates count (a push, a merged pull request, a merge-queue merge); anything else inside the 48 hours is a rewrite, reported as a finding. Answers: `eligible` (the only yes, exit 0), `none`, `up-to-date`, `not-eligible`, `rewritten` (exit 1), `unknown` (exit 2, never a yes) | Code | `scripts/harden/upstream-eligible.sh`, `upstream-quarantine.sh`, `sync-cooldown.sh` |
| The mirror branch | Moves only to the newest commit out of quarantine, fetched by its id, fast-forward only, never back | Code | `scripts/harden/sync-mirror.sh`, the "mirror" job of `.github/workflows/upstream-sync-merge.yml` |
| Before a sync exists | The reviews ask the helper before anything else and fetch only the commit it names | Prompt | `apps/server/templates/harden-sync/upstream-sync-review.md`, `upstream-sync-second-review.md` |
| First review | Builds `sync/YYYY-MM-DD`, reads every change, runs the fast checks and the fork's tests, waits for CI, sets exactly one of `sync-first-pass` (would approve; the rule ignores it), `sync-needs-review` (the owner must look at something in particular) or `sync-hold` (must not be merged) | Prompt | `upstream-sync-review.md` |
| Second review | Asks the helper about the pull request's upstream commit, checks the head's shape, reads the diff on its own, checks the conflict resolutions and CI's result on the exact head (every test shard ran its tests), then compares with the first review. Only it sets `sync-approved`, its verdict, not a go-ahead. It asks the owner "Merge sync pull request #n at head <sha>? Yes or no." | Prompt | `upstream-sync-second-review.md` |
| On the pull request | The commit status "Sync quarantine". Green: `satisfied`, `waived`, `not-a-sync`. Pending: `quarantined`, `rewritten`, `not-approved`, `held`, `unsettled`. Red: `head-moved` (a push at or after the approval, in the same second included), `foreign` (the head branch is in another repository). A `sync/...` pull request gets its first status when it is approved | Code | `scripts/harden/sync-cooldown-report.sh`, `.github/workflows/sync-cooldown.yml` (hourly, on pull request events, after a waiver) |
| Daily readiness report | Says which sync pull requests are ready for the owner's decision; merges nothing and has no permission to | Code | `scripts/harden/sync-merge.sh check-all`, the "check" job of `upstream-sync-merge.yml` |
| The merge | On the owner's yes, `sync-merge.sh merge <n> --head <sha>` from a detached worktree of `origin/harden`. It refuses unless: an open pull request into `harden`, from a `sync/` branch of this repository, whose head is still `<sha>`; `sync-approved` on it and no `sync-hold`; the rule satisfied or waived for that head; the head is upstream code or one merge whose first parent is upstream's and second is `harden`'s; no protected path (`PROTECTED_PATHS` in `harden`'s copy of `upstream-sync-merge.yml`) changed; every check on the head finished and passed, at least one; GitHub reports it mergeable. It waits up to five minutes for checks that are still running. `--owner-reviewed <sha>` lifts exactly the shape and the protected paths. It merges with `gh pr merge --merge --match-head-commit <sha>`, never `--admin` | Person (the yes), Code (the refusals) | `scripts/harden/sync-merge.sh` |
| Waiving the quarantine | A run of "Waive sync quarantine" on `harden`: its check refuses a malformed request, an environment that is not a real gate, a commit that isn't the pull request's head or doesn't bring that upstream commit, and a sync that already meets the rule or is not approved, on hold or pushed to since. The waiver counts only when someone who may waive (the repository's owner, or the logins in `SYNC_WAIVER_APPROVERS`) approved the run in the environment `sync-waiver`. It stands in for the quarantine's answer only | GitHub setting, Person, Code | `.github/workflows/sync-waiver.yml`, `scripts/harden/sync-waiver.sh`, `sync-cooldown.sh` |
| At the release | Everything merged since the last release is asked about at the moment it was merged: approved, not on hold, nothing pushed since the approval, every upstream commit out of quarantine, or waived. Upstream commits that came without a pull request, or a squashed or rebased pull request that carried them, are refused too | Code | `scripts/harden/sync-cooldown-release.sh`, called by `release.sh` |
| Upstream's names coming back | The drift guard, inside `pnpm test` | Code | `scripts/harden/upstream-drift.test.mjs` |

### Pull requests

| Phase | What is checked | Enforced by | Where |
|---|---|---|---|
| Before a push | `pnpm typecheck` and `pnpm lint`, nothing else; a pass is remembered for that tree. Opt-in per clone (`git config core.hooksPath scripts/harden/hooks`). Skipped for tags, deletions, pushes to `harden`, `main` and `mirror`, `sync/` branches, documentation-only branches and a branch that isn't the checked-out commit. `scripts/harden/local-checks.sh` runs the whole `pnpm test` by hand | Code, switched on by a person | `scripts/harden/hooks/pre-push`, `push-checks.sh` |
| Detect changes | A pull request that changes only documentation skips the checks; one that changes the root `README.md` does not, because the drift guard reads it | Code | `.github/workflows/ci.yml`, job "Detect changes" |
| Typecheck and lint | `pnpm install --frozen-lockfile` (the composite action `.github/actions/setup`), `pnpm typecheck`, `pnpm lint` | Code | `ci.yml`, job "Typecheck and lint" |
| Tests | `pnpm test --shard=N/3` on three machines, only for a pull request into `harden` that is not a draft; a failed shard cancels the others | Code | `ci.yml`, jobs "Test (1/3)" to "Test (3/3)" |
| Build and install | `pnpm build`; the self-update test against a fake registry; the packed tarball checked for what it must not contain, installed in an empty folder, `doctor` run, started, and its health, page title and templates route checked | Code | `ci.yml`, job "Build and install" |
| CI result | Green when every job passed (the tests only where expected), or all were skipped as documentation-only; red when a job failed, when the tests should have run and didn't, or ran where they shouldn't | Code | `ci.yml`, job "CI result" |
| Classifier comparison | On a pull request into `harden` that touches the approval classifier, the files it reads or the harness: no case may get a less strict verdict than on the base branch, unless `allowances.json` names it with a reason | Code | `.github/workflows/harden-classifier-compare.yml`, `packages/providers/test/harden-compare/`; [The classifier comparison check](codeharden-classifier-compare.md) |
| Code scanning | Runs on GitHub | GitHub setting | Repository settings (no workflow file) |
| Inside `pnpm test` | The drift guard, the changelog fragments' format, the migration chain, the entry chunk, the versions kept in step, the workflow-shape tests, the prompt-pinning tests, the brand files | Code | See [principle 5](#5-every-correction-becomes-a-check) |
| Nightly on `harden` | `pnpm test:slow`, `pnpm e2e` | Code (`harden-e2e.yml`) | AGENTS.md, "Commands" |
| Not in CI | `pnpm e2e:desktop` | Person | AGENTS.md, "Commands" |
| Factory merge checks | `protected_paths` (fails and goes to a person: `.codeden/`, license files, the project's protected paths and the vision's, deploy and release files unless allowed); `size` (over 5,000 changed lines by default: the PM splits or allows it); `ci` (CI passed; required by default); `review` (an approval for the current head; skipped for docs-only work); `tests`; `test_results`; `security` (the reviewer's security pass, and an audit command when one is set); `ui_evidence`. Up to two revise rounds; auto-merge off by default and only for trusted work; five merges a day; a pause after three failures in a row; a daily budget. These apply to factory work items only | Code, with the reviewer's verdict as input | `apps/server/src/services/factory/checks.ts`, `reviewer-choice.ts`, `trust.ts`; [The software factory](software-factory.md), [The factory loop](factory-loop.md) |
| Verification (outside the factory) | The factory's merge checks on a pull request a project's session opened, with an independent reviewer and fix rounds, when the project is in verification mode; once, without fix rounds, when the project manager asks (`verify_pull_request`). An outside pull request is reviewed read-only and only in a sandbox. Reported as the commit status `CodeHarden verification`; never merges | Code, with the reviewer's verdict as input; the switch is a person's | `apps/server/src/harden/verification/`; [Verification mode](codeharden-verification-mode.md) |
| Dashboard merge | Never offered for a sync, a security hold, a draft, a failed, running or missing check, conflicts or unknown mergeability, changes requested, a linked issue on hold, files or labels not read yet, more files than it reads, unusual file names, more than 200 protected or sensitive files, or a review it still needs. Offered with an acknowledgement for protected and sensitive files, an untrusted author, a change over 2,000 lines or 50 files, and source changed without tests. The merge is pinned to the head shown and the fingerprint of the facts shown, and the acknowledgements must be exactly the ones the server computes then | Person, then Code | `apps/server/src/harden/dashboard/merge-rule.ts`, `ack-files.ts`, `sensitive.ts`, `actions.ts`; [The Dashboard](codeharden-dashboard.md) |

### Releases

| Phase | What is checked | Enforced by | Where |
|---|---|---|---|
| The release commit and tag | Version `YYYY.MMDD.HHMM` in America/New_York; tracked files clean; the tag new here and on `origin`; the last release is the newest release tag `origin` has on `harden`'s own line, and `VERSION` and `state/upstream-base` unchanged since; upstream's tip fetched into a scratch repository must be the tip GitHub reports; one upstream commit contains everything upstream on the branch, and the base doesn't move back; the sync rule for everything merged since (above). `--push` pushes the commit and the tag in one atomic push, never forced | Code, run by a person | `scripts/harden/release.sh`, `sync-cooldown-release.sh`; [Publishing to npm](codeharden-npm-release.md), step 1 |
| The release workflow: before anything | Started by hand or by `release.sh --publish`, dry by default. The tag has the release shape, exists, is part of `harden`, and its `VERSION` matches; the version isn't published on npm and GitHub both, and npm has nothing newer. For a real run: started on `harden`; the environment `release` exists and admits that branch alone (and has reviewers, unless `RELEASE_APPROVAL` is `none`); CI, CodeQL and the end-to-end run passed on the tag's commit or, for a release commit that changes only the version and changelog files, on its parent (a missing end-to-end run is started and waited for). In every run, `pnpm test` passes on the tag's commit, split over three machines. A dry run reports where a real run would stop; it can't tell whether the environment has the signing secrets or whether npm trusts the workflow | Code | `.github/workflows/harden-release.yml`, jobs "Check the release", "Wait for the tests of this code" and "Unit tests (1/3)" to "(3/3)"; `scripts/harden/release-gate.mjs` |
| npm | A checkout of exactly the tag; `pnpm install --frozen-lockfile` and `pnpm build`; the package renamed in a staging copy; the tarball's name, version, command, repository, files and the files it must not have; the bundle built for this package and `VERSION`; its CLI starts and reports both versions; `npx` starts it until its server answers. The publishing job runs none of that code: it checks that the tarball is the one that was packed, asks npm whether the version is there, and publishes with provenance through Trusted Publishing. No token is stored. After the publish: the version published and `latest` pointing to it, installed from the registry into an empty temporary folder, its `--version` reporting both versions, and started with `npx`; its provenance is there, unless it was on npm before the run | Code | `harden-release.yml`, jobs "Pack the npm package", "Publish on npm" and "Verify what was published"; `npm-release.mjs`, `npm-verify.mjs`, `release-start-check.sh`. By hand: `publish.sh`, [Publishing to npm by hand](codeharden-npm-release.md) |
| Desktop: build and sign | All three systems are built without a secret and without a cache, from the commit the first job examined. A real run then signs the macOS app in a job that checks nothing out and installs nothing: one script and Apple's tools, the five Apple secrets, the certificate in a keychain of its own; half-configured signing stops, and so does missing signing unless `SIGNED_INSTALLERS` is `none`. The installers are packed from the signed app in a job without a secret. Both jobs take the app only with the SHA-256 the job before gave it. A dry run signs ad hoc. The Windows installer is not signed. Where a person approves releases, the first step of the signing and of the npm job checks the release code | Code, GitHub setting | `harden-release.yml`, `scripts/harden/mac-sign.mjs`, `apps/desktop/scripts/harden-pack-signed.mjs`; [The desktop installers](codeharden-desktop-release.md) |
| Desktop: the macOS check | The signatures of the apps in the `.dmg` and `.zip` files, the hardened runtime and entitlements, every executable inside signed; Gatekeeper's verdict as if downloaded; with a Developer ID, the signature's authority and a stapled notarization ticket. Each `.dmg`'s app has its native modules for its processor. The one for the machine's own processor is started (its native modules, then the app with the Fake provider until its server and runner answer) and must quit on SIGTERM; a quit its own watchdog completed (exit 137) is a warning. The other (x64) is not started | Code | `apps/desktop/scripts/check-mac-signature.sh` |
| Desktop: the Linux and Windows checks | In the Linux and Windows build jobs, dry and real, before anything is uploaded: on Linux the unpacked app (with Chromium's sandbox setuid root where `sudo` works, else `--no-sandbox`) and each `.AppImage` (extracted, started through `AppRun` with `--no-sandbox`) under a virtual display; on Windows the unpacked app, then the installer run silently into a temporary folder and the app it installed, uninstalled afterwards (best effort). Each starts with a new empty home, a random port and the Fake provider, must answer `/api/health` and, with its install token, `/api/settings`, have a live runner, and stop within the limit: on Linux on SIGTERM (exit 137 from its own watchdog is a warning), on Windows by the close request or then `taskkill /T /F`, with every process of the app gone. The `.deb` is not started. The scripts are read from the commit the run started on | Code | `apps/desktop/scripts/check-linux-launch.sh`, `check-windows-launch.ps1`, `harden-release.yml` steps "Check the Linux app starts and quits" and "Check the Windows app starts and quits"; [What each run starts](codeharden-desktop-release.md#what-each-run-starts) |
| Desktop: publish | Before npm is published, the job "Check the lists of installers" stops when a system's list of files and their SHA-256 is empty, malformed or incomplete. After everything built, the macOS app was signed and npm has the package: no newer release is out; the tag still names the commit; the installers, the `.dmg` and `.zip` files for both architectures and the three update files are there, each with the SHA-256 it had where it was built and a name this version's files have, and nothing else; the GitHub release is created as a draft if the tag has none, the installers attached, the update files last, then published as the latest. A release that is published already gets only the files it lacks. Afterwards every file the update files name is downloaded from the public page and compared with the size and SHA-512 given there | Code | `harden-release.yml`, jobs "Attach the installers and publish the release" and "Verify what was published"; `scripts/harden/release-verify-files.mjs` |

### Updates on the user's machine

| Phase | What is checked | Enforced by | Where |
|---|---|---|---|
| Which package | The npm package name is fixed when the app is built, from `PACKAGE_NAME` (`codeharden` in this repository); no setting changes it at run time. A pack outside this repository refuses without its own `PACKAGE_NAME` | Code | `packages/contracts/src/harden-channel.ts`, `scripts/harden/channel-define.mjs` |
| Which version | The registry's `latest` tag, offered only when it is newer than the running version | Code | `apps/server/src/services/updates/registry.ts`, `packages/contracts/src/updates.ts` |
| When | By default a check on start and every six hours, and an install only when a person presses Update or runs `codeharden update`; the background install is a setting | Code, Person | `apps/server/src/services/updates/` |
| Install and switch | Installed into its own folder under the home, in a staging folder first; the installed package's name, version and files are checked, and its `--version` must report that version, before the pointer to the running version is moved. The launcher starts the newest valid version; after a restart the new version is watched for 90 seconds until it answers `/api/health` with its version, and only a version that exits first is rolled back | Code | `apps/server/src/services/updates/installer.ts`, `app-dir.ts`, `apps/cli/src/launcher.ts`, `restart.ts` |
| Desktop | The update feed is the GitHub releases of the repository fixed when the app was built. Nothing downloads by itself unless the background mode is on; on macOS only a build signed with a Developer ID updates itself | Code | `apps/desktop/src/main/`, `apps/desktop/electron-builder.config.mjs`; [The desktop app](desktop.md) |

### What depends on settings outside the repository

These live in the repository's settings on GitHub. This page says what the code expects; whether a setting is switched on today is read on GitHub, not here.

- **The environment `release`** (Settings › Environments): only `harden` may use it, no required reviewers with `RELEASE_APPROVAL` set to `none`, and the secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` (and `RELEASE_TOTP_SECRET` where a person approves releases). The workflow refuses a real run when it is missing or admits anything else. The owner creates it by hand ([The environment](codeharden-release.md#the-environment)).
- **npm's trusted publisher** for the package (npmjs.com, the package's settings): this repository, `harden-release.yml`, the environment `release` ([npm trusts the workflow](codeharden-release.md#npm-trusts-the-workflow)).
- **CodeQL's default setup** (Settings › Advanced Security): a release waits for its run.
- **The environment `sync-waiver`**: required reviewers, the bypass off, only `harden`, no secrets. The waiver workflow refuses when it isn't a real gate ([The environment](codeharden-sync-cooldown.md#the-environment)).
- **The repository variables** `UPSTREAM_REPO`, `UPSTREAM_BRANCH`, `PACKAGE_NAME`, optionally `HARDEN_BRANCH`, `MIRROR_BRANCH`, `SYNC_WAIVER_APPROVERS`, `SIGNED_INSTALLERS` and `RELEASE_APPROVAL`.
- **Required status checks on `harden`** ("CI result", "Sync quarantine"), through branch protection or a ruleset. The code is built so they can be required: every pull request into `harden` gets "Sync quarantine" green unless it brings upstream commits, and "CI result" always runs. `scripts/harden/setup-fork.sh` does not create branch protection, rulesets or environments; it reports whether the two checks are required and lists what is missing ([In a fork](codeharden-sync-cooldown.md#in-a-fork)).
- **Code scanning and the review bot**, switched on in the repository's settings.
- **Upstream's Release workflow** (`.github/workflows/release.yml`) is disabled; `setup-fork.sh` disables it in a fork.
- **Merge methods**: with squash and rebase merging off, a sync can only be merged with its history ([Requiring the status](codeharden-sync-cooldown.md#requiring-the-status-on-the-working-branch)).
