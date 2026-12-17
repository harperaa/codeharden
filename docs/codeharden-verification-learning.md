# The learning loop

Verification records every correction with its cause from the first run ([Verification mode](codeharden-verification-mode.md), "What is recorded"). The learning loop is what uses those records: the reviewer's lessons reach later agent sessions, each lesson is measured against the failure it came from and retired when it doesn't reduce it, and a correction that keeps coming back is proposed as a code check, a process fix or a line for the repository's `AGENTS.md`. It is phase 5 of [the verification design](codeharden-verification-design.md) (§3.4), part of [How CodeHarden verifies changes](codeharden-verification.md) (principle 5).

Everything below is decided by code over the record (`<home>/harden-verification.db`). A model writes a lesson's text; it never decides where a lesson goes, whether it worked, or what is proposed.

## How a lesson reaches agents

A lesson is recorded `listed` when a verification reviewer writes it, and only when every commenter on the pull request is trusted (this install's GitHub account, the project's trusted authors, or someone with write access). An outside pull request's lessons are never kept.

A listed lesson **enters briefs** one day after it was recorded, when all of this holds:

- the project's **Learn from reviews** (factory tuning) is on;
- it came from a run of the project's own pull request (not an outside one) that is in this record;
- it was recorded in this record (a lesson carried over by **Start a new record** stays listed: its run is in the set-aside file);
- it is still `listed`.

Entering briefs is a `lesson.changed` record; the first record still says `listed`. No person's confirmation is needed for a project's own lessons (only for lessons shared across projects, below).

Lessons in briefs (`in_briefs` or `restored`) reach agents in two places, both through the factory's "notes, not instructions" block:

- **The factory's briefs** (the builder, the reviser and the reviewer): at most 5 of the brief's 20 lesson places, the newest first, after the factory's own lessons and never repeating one of them.
- **Agent sessions' system prompts** in a project with verification mode on and in effect (a verification reviewer's session excepted), and the verification reviewer's brief for a project's own pull request. An outside pull request's reviewer gets none, in its brief or its system prompt.

With **Learn from reviews** off, no verification lesson reaches any brief or system prompt, whatever its state.

What never reaches a prompt: a comment's, a review bot's or an outside review tool's words. Outside tools' findings are counted (below), never quoted.

## How a lesson is measured

Each lesson has a cause and an area (the folder it concerns). Its effect compares two windows over the runs that touched its area:

- **before**: the 30 days before it entered briefs;
- **after**: the time since.

Each window gives the runs and how many of them failed with the lesson's cause (a failed check with that cause, a reviewer's finding with it, or an outside tool's finding with it once confirmed addressed), and that per 10 runs. The verdict, in this order:

1. fewer than 3 failures before: **not measurable**;
2. fewer than 10 runs after: **too early**;
3. after at or above 0.8 × before (compared exactly, in whole numbers): **no effect**;
4. otherwise: **reduces**.

A lesson is judged only while briefs deliver it: nothing is retired or proposed from a lesson's effect while the project doesn't learn from reviews, or while the lesson isn't one of the five a brief carries. A lesson in briefs with **no effect** is retired by code and a code check is proposed in its place, naming the failures of the runs its "after" figures counted. A person's **Restore** puts it back and code never retires a restored lesson again. A lesson that has **reduced** its cause on each of the last 60 days (today's verdict and the 59 before it) is proposed as an `AGENTS.md` line.

**The factory's own lessons** have no cause in the factory's store, so they are not measured. One recorded again by a reviewer after it entered the factory's briefs is flagged **no effect**, with **Forget** beside it. Code never forgets one: Forget is a person's click, and it first records a copy of the lesson in the verification record (`forgotten_in_factory`), then calls the factory's own Forget. The copy reaches no brief.

## Proposals

Code-check and process-fix proposals are written by code from facts only: the cause, the area, the counts, the pull request numbers and the time lost. A path is named only when it is a plain path; a command, a finding's text or a reviewer's words are never in one. An `AGENTS.md` proposal is the exception: the line it proposes is the lesson itself, which a reviewer wrote on trusted work, shown in a text block and marked as a reviewer's words; nothing else in it comes from a model.

- **A code check**: a cause seen on 3 different runs in 30 days in one area (failed checks, reviewer findings, and outside tools' findings once confirmed addressed, from the tools confirmed now), or a lesson retired for no effect (naming the failures of its cause in its area in the runs its effect counted since it entered briefs). Causes that no code check can catch (protected paths, a stalled reviewer, GitHub or the provider being down, conflicts, CI not starting or stuck, no safe place, other) are never proposed, a retired lesson's included.
- **A process fix**: a process cause seen 3 times in 30 days (an approval wait, a stopped and resumed session, a restarted builder, a push after ready, a merge conflict), with the kind of fix code chose from the cause: a guidance line, an allowed command (which the person picks: the text never names one), a setting, a look at the runner, or the merge order.
- **An `AGENTS.md` line**: a lesson that reduced its cause for 60 days in a row. Proposed once per lesson.

One proposal of a kind, cause and area is open or filed at a time. After it is merged or dismissed, a new one counts what happened since the previous one was created, so failures recorded while it was open count towards the next.

A person **files** a proposal (it opens an issue in the project's repository with the proposal's title and text, without labels) or **dismisses** it with a reason. Nothing is filed by code. Dismiss is refused while File is in flight for that proposal, and while an issue GitHub opened for it still waits to be recorded (File again records that issue instead of opening another); a File that failed before any issue existed leaves Dismiss open. When GitHub has closed the filed issue as completed (a closed issue without GitHub's reason stays filed), and a merged pull request that links it was merged at most two minutes before the issue closed, the proposal is **merged** and the lessons it concerns leave the briefs: an `AGENTS.md` line's lesson becomes `in_repository`, a code check's lessons (its own lesson, or the lessons of its cause and area) become `replaced_by_check`. Both are still measured.

**Start a new record** carries open and filed proposals over with the lessons; runs stay in the set-aside file.

## Corrections

The page shows, per cause over the last 30 days, the failures a fix round turned green (by who fixed them: the owning session, a fixer session or a person) and the outside tools' findings confirmed addressed.

## On the page

Each project's block on the Verification page has **Lessons**: each verification lesson with its cause, its state (listed with the time it enters briefs, or carried over and not promoted automatically; in briefs; retired; restored; replaced by a check; in the repository) and its effect, with **Retire** and **Restore**; the factory's lessons with the **no effect** flag and **Forget**; open and filed proposals with **File issue** and **Dismiss…**, and the issue's text to read before filing; and the corrections by cause. Every action is for this computer only (403 `this_computer_only` from another device).

## Routes

Under `/api/harden/dashboard/verification`, behind the app's sign-in. No MCP tool reaches them.

| Route | What it does |
|---|---|
| `GET /projects/:id/learning` | The project's lessons, factory lessons, proposals and corrections (`VerificationLearningView`) |
| `POST /projects/:id/lessons/:lessonId/retire\|restore\|forget` | A person's action on a lesson (this computer only) |
| `POST /projects/:id/proposals/:proposalId/file\|dismiss` | File as an issue, or dismiss with `{ "reason": "…" }` (this computer only) |
| `GET /shared` | Lessons offered for all projects, global lessons with their state and effect per project, shared checks with their adoption (`VerificationSharedView`) |
| `POST /shared/lessons` | Use a lesson in all projects: `{ "candidate": "<key>", "text": "…" }` (this computer only) |
| `POST /shared/lessons/:id/retire\|restore\|withdraw` | Retire or restore it in one project (`{ "projectId": "…" }`), or withdraw it from all (this computer only) |
| `POST /projects/:id/shared-checks/:proposalId/decision` | The project's decision on another project's shared check: `{ "decision": "adopt", "issue": 12, "changes": "…" }` or `{ "decision": "decline", "reason": "…" }` (this computer only) |

## Across projects (phase 6)

Lessons stay per project. Two things cross projects, and neither does so by itself.

**Global lessons.** The "All projects" block on the Verification page offers **Use in all projects…** for:

- a verification lesson whose verdict in its project is **reduces**; or
- a cause seen on 3 runs in 30 days in each of 2 or more projects. The newest lesson in briefs with that cause in those projects, if there is one, gives the starting text; otherwise the person writes it.

Causes no lesson can prevent (a protected path, the infrastructure, `other`) are never offered. A person on this computer reads the text, may edit it, and confirms; only a candidate the rule offers at that moment can be confirmed, and the text is cleaned like a reviewer's lesson. Nothing is ever shared by code: reviewer-written text from one repository reaches another project's prompts only through that click.

A confirmed global lesson is stored with records of its own (`global_lesson.recorded`, `global_lesson.changed`, filed under its source project) and a projection table of its own, `global_lessons`. It is kept apart from `lessons`, whose `project_id` stays required, rather than given a sentinel project. It reaches the briefs and system prompts of every project that learns from reviews, through the same two places as a project's own lessons, after that project's own lessons and within the same 5 places. The project its source lesson came from keeps its own lesson and doesn't get the copy. A global lesson from a recurring cause with no source lesson reaches every project.

It is measured in each project from its confirmation, with the same formula, over that project's whole repository (the source's folders name nothing elsewhere). Code retires it in a project where it has no effect while that project's briefs carry it. A person can retire or restore it per project on the page; a restore stands, as for a project's own lesson. Retiring it in one project leaves it in the others. **Withdraw** takes it out of every project.

**Shared checks.** A code check proposal (above) that was filed and merged is measured like a lesson: failures of its cause in its area, the 30 days before the merge against the time since. With verdict **reduces**, code writes one **shared check proposal** in the source project from facts only: the cause, what the check tests (the source issue's text, itself written by code), the before and after figures, and the example (the project, the pull request number and link, and the paths of its files, as data in a fenced block). No model's or reviewer's words, and no code.

- **Delivery.** Each other project with a PM thread gets one message a day at most, with that day's proposals, through the PM's normal message queue. The message is written by code, quotes each proposal inside a fenced block as data from another repository, and says how to adopt it. The source project gets none. A project without a PM session gets nothing (no session is started) and sees the proposal on its page. Each delivery is recorded, so a restart sends nothing twice.
- **Decisions, without a PM tool.** The PM and the orchestrator get no new tool. To adopt, the PM adapts the check and files the project's own issue with `create_issue`, under the project's normal rules, with the line `Adopts shared check <proposal id>` on a line of its own. Code reads that line from issues by the project's trusted authors and records the adoption. To decline, the PM tells the person, who records the reason on the page. A person can also record an adoption there, with the issue's number and what changed from the example. A decline needs a reason, an adoption an issue.
- **Measured where adopted.** When the merged pull request that resolves the adopting issue is seen, the check is measured in that project over its whole repository. The source shows "adopted by N projects, improved in M": M counts adoptions whose check reduces its cause there and whose decision says what changed.

## When it runs

The loop runs 15 seconds after the server starts and then every 10 minutes: it enters lessons into briefs, measures and retires, proposes, and follows filed issues. A project whose pass fails is logged and the others go on. The across-projects pass follows it: it retires global lessons per project, makes shared check proposals, reads adopt lines, follows adopted issues and sends the day's messages; one step that fails is logged and the others go on, and a pass doesn't start while the last one is still running.

## Choices where the design left a detail open

- A lesson carried over by **Start a new record**, or one from an outside pull request's run, never enters briefs by code.
- A restored lesson is never retired by code again.
- Lessons in briefs are ordered newest first; their area doesn't order them, since a brief or a system prompt is written before the paths a session will touch are known.
- A run counts once per cause, however many checks or findings it had with it.
- Runs recorded before areas were (and factory runs, which have none) count only for lessons without an area.
- A factory lesson's "no effect" means it was recorded again after it entered the factory's briefs.
- Proposals are read from their records (the last record of each wins), with no table of their own. The record's schema version is still raised (to 6), so an older build refuses the file as newer instead of failing on the new record kinds.
- Issues are filed without labels, so the factory treats them as any issue by this install's account.

## Known limits

- Process fixes are proposed from the process records the factory intake writes (phase 3b), so only for what the intake records.
- The effect measure needs the lesson's area to have had runs before and after: a lesson in a quiet folder stays "not measurable" or "too early" for a long time.
- A merged pull request closes a filed issue only as GitHub reports it to the app's synced pull requests. The synced data doesn't say which pull request closed an issue, and a pull request's links include closing keywords in its body, so the times are the evidence: an issue closed as completed more than two minutes after the merge (a person closing it later, or a sync that recorded no merge time) stays filed, and a person closing it by hand within two minutes of such a merge would count.
- Which lessons a brief carried in the past isn't recorded: a lesson carried now is judged over its whole time in briefs, including any time it was outside the five a brief carries.
- An issue GitHub opened whose recording failed is remembered in memory only: a restart before File is pressed again forgets it, and File then opens a second issue.
- A lesson offered for all projects that a person doesn't want stays offered: there is no dismissal for a candidate yet.
- A global lesson **Start a new record** carries over goes back into briefs as it stood: a person confirmed it once, and that confirmation is carried with it.
- A shared check's merge time is when the record saw its proposal merge (within a pass), not GitHub's merge time.
- The source project's PM isn't told when another project's adoption improves on its check; the count shows on the page.
- An adopt line counts only in an issue the app has synced, by an author the project trusts; one in a comment doesn't count.
