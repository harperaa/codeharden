# Orchestration

CodeDen runs three kinds of agent: one **orchestrator**, one **project manager (PM)** per project, and any number of **agent sessions**. They're all ordinary agent sessions on Claude Code, Codex, OpenCode, Cursor or Antigravity CLI; what differs is their role, system prompt, working directory and tools.

| Role | How many | Works in | Can edit code? | Purpose |
|---|---|---|---|---|
| Orchestrator | 1 | `~/.codeden/orchestrator/` | No | Your front door: creates and configures projects, routes requests to PMs, summarises status across projects |
| Project manager | 1 per project | The project root, read-only | No | Triages issues, plans work, starts and steers agent sessions, reviews results, escalates to you |
| Agent | Many | Its own worktree and branch, or the project checkout when the PM asks for that explicitly | Yes | Does the work: code, tests, PRs, evidence; checkout work such as updating local `main` |

The orchestrator and PMs run **read-only**: Claude gets no edit tools and a policy that denies writing commands, Codex gets a read-only sandbox, and CodeDen's policy refuses OpenCode's, Cursor's and Antigravity CLI's edits and writing commands (Cursor stays in its `agent` mode, since its read-only `ask` mode tells the model not to call CodeDen's tools). They act only through CodeDen's tools. Choose the provider, model and effort for each role in **Settings → Providers** (Claude Code is the default for the orchestrator and PMs when it's available).

The PM never runs a write, a `git pull`, a `git fetch`, a merge, a restart, or any other action that changes the project checkout or the local preview. Each owner request that needs that work becomes an agent brief (`start_session`, or `message_session` when a session is already on it). `start_session` starts a new worktree unless `workspace` is `repo_root`, which is only for a request that names the local checkout or the local preview (for example bring local `main` up to date after a merge, then confirm the preview). A worktree that cannot be made is never replaced by the project folder. When a command is refused, the PM starts or messages an agent and does not retry the refused command. On Cursor, a policy denial is followed in the same turn by a prompt that carries the policy reason (`This session is read-only: …`); Cursor CLI 2026.11.17 still labels the tool result `User rejected`.

**Which provider they run on.** The orchestrator and PMs use the provider, model and effort set in **Settings → Providers → Defaults per role** (first-run setup asks for the same under **Who does what**); for a PM, its project's own **Default agent** (project settings, or `defaultProvider` in `.codeden/project.json`) wins over that setting when the project has one. On **Auto** they take the first provider that is installed and signed in, in the order Claude Code, Codex, OpenCode, Cursor, Antigravity CLI. A session can't change provider, so the model picker in their chat offers the models of their current provider only, with **Change provider** leading to that setting.

When you choose another provider there, the current orchestrator or PM conversation is retired (stopped and archived) and your next message starts a fresh one on the new provider. Messages that were still waiting in the old conversation's queue (yours, tasks the orchestrator handed a PM, and its questions to a PM, which still get their answer) move to the new one in the same order, and it then starts right away instead of waiting for your next message. A conversation with a turn running, or waiting on your approval or answer, is left to finish: it is retired with the first message or wake after that turn has ended, and its chat shows the old conversation until then. Going back to **Auto** keeps the conversation where it is. Project notes, scheduled wake-ups, updates not yet delivered, the status digest and the work in progress carry over. The old conversation's history doesn't, and its failed-run items leave the inbox.

Only a change of that role setting moves them. Changing a project's **Default agent** (or `defaultProvider` in `.codeden/project.json`) leaves the project's PM conversation where it is; it decides where the PM's next fresh conversation starts. Nothing is retired while the runner is restarting, or while it doesn't have the provider you chose: the conversation moves at its next message or wake once the provider is there. If the new conversation can't be started, the old one is kept with its waiting messages. A setting that already named another provider before CodeDen could move them takes effect when you next change it (choose another provider, then the one you want).

**Starting a conversation over.** The orchestrator's and each PM's chat is one long conversation. When it has grown hard to read or carries stale context, choose **Start fresh…** in the chat's ⋯ menu. After you confirm, the current conversation is archived and a new, empty one starts on the provider and model set in **Settings → Providers → Defaults per role** (so it is also a way out of a provider that keeps failing). Project notes, scheduled wake-ups, updates not yet delivered, open inbox items and the work the PM started carry over; the old history doesn't, and nothing is deleted. Start fresh waits while a turn is running or a question or approval is open: the menu says which. The earlier conversation stays readable but can't be continued; open it from the toast, from search, or, for a PM, from the project's **Archived** sessions. The same holds for a conversation retired by a provider change.

**When a provider runs out.** CodeHarden ships this switched off: a turn that fails at its provider's usage limit fails like any other and waits for you. Turn it on with **Settings → Providers → Defaults per role → Switch provider automatically when a limit is hit**. With it on, if the orchestrator's or a PM's provider reaches its usage limit in the middle of a turn, CodeDen moves them to another provider that is installed and signed in, sends your message again there and tells you: "Switched from A to B: A hit its usage limit (until 14:30)" appears in the chat and in the inbox. The conversation starts over on the new provider, as with Start fresh; notes, wake-ups, inbox items and queued messages carry over. Once the limit has reset, their next turn moves back to the provider you chose, with the same notice. If the provider didn't say when it resets, they stay where they are until you pick a provider in **Settings → Providers → Defaults per role**. If no other provider is ready, nothing is switched and the chat says so. Turn it off again in the same place.

**What they bring to you (decision style).** CodeHarden tells the orchestrator and every PM to settle small things themselves and bring you only what needs you. They decide and carry out wording, naming, defaults, minor review findings, follow-up fixes, extra verification, docs-only changes and which review to run, and mention each in one line at most. You get large issues with security or performance impact, and steps only you can take (a click they have no tool for, a credential and, outside what you asked for, spending money, a release, a message to people outside the project, a destructive or irreversible step). Each comes with one recommendation, the exact next step and what happens if you do nothing. Summaries lead with the outcome and hold at most one or two decisions; the rest goes in the pull request or the project notes. They don't report work as done on an agent's report or a green badge alone: they read the change and see the tests run first. None of this widens what they may do. What you ask them for in your own message is covered, merges and the release included ([Owner grants](codeharden-owner-grants.md)). Switch it in **Settings → General → Decision style**: **Resolve small things, bring me only large issues with a recommendation** (the default) or **Report everything**, which leaves their instructions as CodeDen's own. A change applies to conversations started after it, and to resumed ones on Claude Code, Codex and OpenCode (Cursor and Gemini CLI keep a resumed conversation's first instructions); **Start fresh…** applies it at once on every provider.

**One yes is enough (owner grants).** What you ask the orchestrator or a PM for covers everything finishing it takes: merges, the release, settings, your agents' approval cards. It keeps your words as a grant, works it through without asking again, tells you each change in the inbox, and reports at the end. See and end live grants in **Settings → General → Owner grants**. What a grant can cover, and what always stays with you: [Owner grants](codeharden-owner-grants.md).

## How work flows

1. **Work arrives.** You ask the orchestrator or a PM, you start a session yourself, a PM picks up a GitHub issue, or an automation fires.
2. **A session starts.** The PM (or you) names a provider, model, brief and optionally an issue. CodeDen creates the worktree and branch and starts the session in the runner.
3. **The agent works.** It may ask questions or request approvals (both land in your inbox), share screenshots, report progress, and finally open a PR with evidence linked to the issue.
4. **Notices wake the PM.** Session and GitHub events become typed notices, batched into an "updates since your last turn" summary.
5. **The PM decides.** It follows up with the agent, reports to the orchestrator, or asks you. It merges a pull request only when you asked for that ([Owner grants](codeharden-owner-grants.md)); automatic merges only happen in the [factory modes](software-factory.md).
6. **The orchestrator wakes only for what matters.** PMs can mark messages as informational so routine updates don't wake it.

## Talking to them

- **Orchestrator:** in the sidebar (**Alt+O**), or in [the Den](den.md), a full-screen view of the same conversation with your factories around it (**Alt+Shift+D**). Try "What's going on across my projects?", "Create a project for C:\code\api", or "Ask the storefront PM to look at issue 12".
- **PM:** **Project manager**, the first row under each project in the sidebar (unfold the project with the arrow on its tile), with a dot that shows whether it is waiting on you, working or idle. The project's **Project manager** tab and the project's menu in the sidebar open it too.

Both roles only read your code: agents they start make the changes. The running cost is at the top of each chat, and the model in the message box.

<p>
  <img src="images/harden/orchestrator-summary.png" width="49%" alt="The orchestrator answering &quot;What's going on across my projects?&quot; with sample projects: what each project is doing, what waits on you, and follow-up suggestions under its reply">
  <img src="images/harden/pm-chat.png" width="49%" alt="A sample project's PM thread: a brief from the orchestrator, the PM's reply, an updates-since-your-last-turn summary and the PM's triage report, with Read-only in the header and the Dev preview and Verification mode switches under it">
</p>

## Status digests

Every time the orchestrator or a PM wakes (you message it, a notice arrives, another role asks it something), CodeDen prepends a fresh, compact status block to its input, so it knows the current state without spending a tool call:

- **PM digest:** running and queued sessions (work key, purpose, status, last progress, age), the next scheduled automation runs, open inbox items, and recent finishes and failures.
- **Orchestrator digest:** the same, rolled up per project.

The digest's opening tag carries the time in UTC plus your timezone and local time, for example `<codeden_status … at="2026-11-13T19:54:36.000Z" tz="Africa/Johannesburg" local="2026-11-13 21:54">`. That way the orchestrator and PMs tell you clock times in your own time. The timezone is the one usage reports count days in (the usage settings' timezone, else your computer's). `schedule_wakeup` and `list_wakeups` show a wake-up's local time next to UTC, too.

Undelivered notices follow as an "Updates since your last turn" list. Each block is wrapped in its own tags, `<codeden_status>…</codeden_status>` and then `<codeden_updates>…</codeden_updates>`, and everything after them is what you (or the waking role) actually wrote. The tags matter because a notice can quote a multi-paragraph message. If free text in a block contains one of these tag names, it is defused, so only CodeDen's own tags open and close a block.

In the transcript both blocks fold into a **Status sent to agent** marker you can expand, and the message bubble shows only your own text.

## Notices

Notices are structured records, not text to be parsed back. They render as cards in the PM and orchestrator chats.

| Notice | When |
|---|---|
| `session.finished`, `session.needs_input`, `session.failed` | A session ended its work, is waiting on you, or failed |
| `pr.opened`, `pr.checks_passed`, `pr.checks_failed`, `pr.merged` | GitHub sync saw a PR change |
| `review.submitted` | A review was submitted on a PR |
| `issue.opened` | A new issue arrived |
| `automation.skipped` | A scheduled run was skipped (overlap, quiet hours, daily cap, ...) |
| `conflict` | A start request matched running work |
| `pm.message` | A PM messaged the orchestrator |
| `factory.update` | Factory events: work ready to merge, failures, escalations, regressions, or the daily digest |

**Wake-ups are rate limited.** Notices about work started by a PM, the orchestrator or an automation wake the PM after a 5-second debounce (30 seconds at most), and each role is woken at most 6 times per 10 minutes. New issues always wake the PM; PRs that don't belong to a session wake it only for openings and reviews.

## Work keys and conflicts

Every session and automation run records **what** it is, so CodeDen can stop duplicate work before it starts:

| Field | Example |
|---|---|
| `startedBy` | you, the orchestrator, a PM or an automation (with its id) |
| `purpose` | "Write the v0.2 release notes" |
| `workKey` | `issue:142`, `pr:57`, `automation:security-audit`, `request:write-the-v0-2-release-notes` |
| `scope` | the project, optionally narrowed to paths (`src/auth`) or an area (`ui`) |
| progress | the agent's last `report_progress` line |

If you don't give a work key, CodeDen derives one: `issue:<n>` when an issue is linked, otherwise `request:<slug of the purpose>`. You can set one from the **⋯** button at the top of a **New session**, before you send its first message.

**Conflict check.** Starting a session, running an automation or a scheduled trigger first looks for running or queued work in the same project with the **same work key**, or the **same kind** of work (the part before the colon) with an **overlapping scope** (the same area, or paths where one contains the other). Work scoped to the whole project never counts as overlapping.

When there's a match, nothing starts. Instead the caller gets the existing work's details and four choices:

| Choice | Effect |
|---|---|
| **Wait** | Queue behind the existing work |
| **Skip** | Don't start anything |
| **Join** | Send the request to the existing session as a follow-up |
| **Force** | Start anyway; the reason is recorded |

A PM chooses for itself (join when the request adds to the running work, wait when it has to follow it, skip when it's the same work) and tells you in one line what it chose. A conflict from something you started appears as a card in place and in the inbox, and you choose. Example: you ask the orchestrator for a security audit; it asks the PM, which sees `automation:security-audit` already running, skips the duplicate and replies with the audit's progress. Nothing is duplicated.

## Now and next

A project's **Sessions** tab shows what needs you, what's working and what finished, with the scheduled automation runs under **Coming up**. From there you can skip the next run of a schedule. PMs can do the same with `skip_next_run`, for example when an audit you started by hand will still be going at the scheduled time.

![A sample project's page: its project mode set to Assisted, the Now / Next strip with one session waiting on you and the next scheduled security audit, the project's spend with sample figures, its active session, and two automations, one switched on](images/harden/project.png)

## Tools by role

Agents see only the tools for their role; everything else isn't listed at all. The core and situational-awareness tools are always loaded; the rest sit behind tool search so they don't fill the context window.

| Role | Tools |
|---|---|
| Orchestrator | `get_overview`, `list_projects`, `create_project`, `update_project`, `message_pm`, `ask_pm`, `list_inbox`, `schedule_wakeup`, `list_wakeups`, `cancel_wakeup` |
| PM: sessions and status | `get_project_status`, `list_sessions`, `get_session`, `start_session`, `message_session`, `stop_session`, `answer_question` |
| PM: automations | `list_automations`, `run_automation`, `list_scheduled_runs`, `skip_next_run`, `pause_automation`, `resume_automation`, `cancel_queued_run` |
| PM: issues and PRs | `list_issues`, `get_issue`, `triage_issue`, `create_issue`, `report_triage`, `comment_on_issue`, `get_pr_status`, `wake_on_checks` |
| PM: inbox | `list_inbox_items`, `resolve_inbox_item` |
| Orchestrator and PM: factory setup | `factory_guide`, `factory_setup_status`, `read_vision`, `write_vision`, `commit_project`, `create_github_repository`, `set_autonomy_mode`, `choose_missing_ci`; the orchestrator also `create_app_project` |
| Orchestrator and PM: what you asked for | `record_owner_grant`, `list_owner_grants`, `end_owner_grant`, `list_owner_controls`, `owner_change`, `merge_pull_request`, `answer_approval`, `release_for_owner`; the orchestrator also `pass_owner_grant` ([Owner grants](codeharden-owner-grants.md)) |
| PM: other | `message_orchestrator`, `read_project_notes`, `update_project_notes` (`.codeden/notes.md`), `ask_user`, `schedule_wakeup`, `list_wakeups`, `cancel_wakeup` |
| Agent | `report_progress`, `ask_user`, `share_to_chat`, `suggest_followups`, `finish`, `create_pull_request`, `attach_evidence`, `comment_on_issue`, `get_pr_status`, `wake_on_checks`, the `browser_*` tools |
| Everyone | `generate_image` (when an image engine is available) |

Factory projects add a few more (see [The software factory and the dark factory](software-factory.md)).

### Setting up a factory

Ask the orchestrator (or a project's PM) to set up a software or dark factory, and it walks you through it: the vision, the first commit, GitHub and the mode. See [Set one up with the orchestrator](software-factory.md#set-one-up-with-the-orchestrator). The tools that change something work only in a turn your own message started, and a GitHub repository is created only after your own yes to a card with its exact name and who can see it.

In a factory project, a change you ask for in chat becomes a GitHub issue that the PM files, and the factory builds it.

### Asking and answering

- **Defaults first.** Agents, PMs and the orchestrator decide routine details themselves (naming, approach, scope, provider and model), say what they assumed so you can override it, and keep going. Outside what you asked for, they ask you only for destructive or irreversible steps, spending money or credentials, outward-facing actions (publishing, releases, deploys, messages to people), protected areas, or a request that can be read two very different ways.
- **Commits and pull requests.** An agent in its own worktree commits as it goes without asking. It opens a pull request by itself when a PM or an automation started it; in a session you started, it opens one when you ask and otherwise offers it as a suggested follow-up. An agent working in your checkout instead of a worktree doesn't commit unless you ask.
- **`ask_pm`** (orchestrator → PM) waits up to 3 minutes for the PM's answer; a later answer arrives as a message.
- **`message_orchestrator`** with `informational: true` never wakes the orchestrator; it shows in its next digest.
- **`ask_user`** (agent or PM → you) puts a question card in the transcript and the inbox. The tool waits up to 4 minutes; if you haven't answered, the agent is told to finish what it can, and your later answer is sent to the session as a new message. This works the same on every provider.
- **`answer_question`** (PM → agent): a question from work the PM, the orchestrator or an automation started wakes the PM first. When the brief, its notes or the vision settle it, the PM answers it; the agent carries on and the inbox item closes as answered by the PM. Approvals, MCP servers' forms (their answers go to an external tool as data), and questions from sessions you started, wait for you, unless your own request to the PM covers the answer ([Owner grants](codeharden-owner-grants.md)).
- **`resolve_inbox_item`** (PM → inbox): the PM clears a stale item of its project with a one-line reason, for example a triage decision whose issue was fixed another way. Only triage decisions and messages that only inform; approvals, questions and messages that ask you to act wait for you. The item shows under **Recently resolved** as "PM: <reason>", with **Restore** to put it back. `list_inbox_items` gives the PM every open item of its project, not just the few its status digest names.
- **`schedule_wakeup`** (orchestrator or PM → itself): wake me in N minutes, or at a time up to 7 days ahead, with a note. When it's due, CodeDen wakes them with the note and the usual status digest, so they can check on work or try again later without you prompting them. Wake-ups survive restarts; `list_wakeups` and `cancel_wakeup` manage them (at most 20 pending each).
- **`start_session` with `reportTo: "orchestrator"`** (PM): for work the orchestrator passed on. When the session finishes (calls `finish`) or fails, the orchestrator is woken with the result too, so it can tell you.
- **`start_session` with `workspace: "repo_root"`** (PM): for an owner request that names this project's checkout or the local preview. Leave `workspace` out for the usual new worktree.
- **Passing a chat attachment** (PM and orchestrator): when you attach a file, CodeDen stores it as that chat's artifact and names its id on the message. The PM passes those ids as `artifactIds` on `start_session` or `message_session`; the orchestrator does the same on `message_pm` or `ask_pm`. CodeDen copies each file into the receiving session's own artifacts and attaches the copy, the same way a file you attach on that session would arrive. A message the loop guard holds is copied onto whichever PM session receives the next wake, including after that PM's conversation is replaced. The receiver can open its copy. It still cannot list or read another session's artifacts, and CodeDen's home stays closed. An id from another session, another project, or a missing id is refused. Secrets files stay refused.

## The inbox

The inbox collects everything waiting on you:

| Kind | Examples |
|---|---|
| Question | An agent or PM used `ask_user` |
| Approval | A risky action under the default autonomy level |
| PR review | A session's PR is out of draft and its checks passed |
| Failed run | A session or automation run failed |
| Triage | "Should I take this on?" for a triaged issue |
| Conflict | A start request that matched running work |
| Automation result | Results flagged for attention, the factory digest, budget alerts |
| Message | A message addressed to you |

Each item links to its session, issue and PR, and can be answered in place. The sidebar shows the count, and the **Waiting on you** box lists the top items. Toasts are on by default; browser notifications are opt-in in **Settings → Notifications**.

![The inbox with sample projects: a conflict with work already running, with Wait, Join, Skip and Force, an approval to force-push with Approve once, Deny and Always allow this session, and an agent's questions](images/readme/inbox.png)

### Failed runs

- **One item per run.** A session has one **Failed run** item. If it fails again (another crash, a Retry that fails), the same item is updated with the latest error and counts the attempts ("Failed 3 times"). A second item is never added, but each failure still wakes the PM, reaches the orchestrator for work it passed on, and fires `session.failed` automations.
- **Retry is honest.** **Retry** runs the session again on its provider. While that provider can't run (not installed, too old, signed out, at its usage limit), Retry is off. The item says why and what fixes it ("Codex is not signed in. Fix it with `codex login`"), and **Continue on another provider** hands the work off instead. A retry that fails says why in its toast ("Retry failed", with the error) and updates the same item. Before refusing, CodeDen checks the provider again, so Retry works right after you sign in or update the CLI.
- **Failed runs settle on their own.** An item resolves itself, with a short note, once its work has moved on: the session ran again, another session doing the same work succeeded (a re-run, a hand-off or a fork; not a reviewer on the same issue), a pull request of the work merged (or the session's own was closed), the factory item for the work is done or dropped, or the same work failed again the same way in a later session (its newer item is the one that counts). This also runs when CodeDen starts, so items left from earlier settle too. The note shows under **Recently resolved** ("Resolved 2m ago · PR #12 merged").
- **The factory's own failures never wait on you.** A factory reviewer or builder that fails is restarted by the factory, on another provider when its own can't run, so its failure is recorded already settled (see [the software factory](software-factory.md#settings-and-limits)).
- **Dismiss all** next to **Failed runs** clears them all at once.

Not everything that lands in the inbox needs you, so CodeDen tags each item and only some kinds raise a toast or a notification. **Settings → Notifications → Notify me about** has four switches:

| Category | What it covers | Default |
|---|---|---|
| Needs you | PRs only a person can merge (auto-merge off, an untrusted author, a protected area), factory decisions flagged `needsHuman`, start conflicts, budget alerts | On |
| Failures | Failed runs of sessions you or a PM started, a paused factory loop, a regression after a merge, a worktree that couldn't be removed | On |
| Factory activity | What the factory handles itself: its decisions, the PRs it reviews and merges, its own sessions' failures, stopped items, the daily digest | Off |
| Automations | Automation results and triage decisions | On |

Switched-off categories still land in the inbox (and the factory's in the daily digest). Several updates within a few seconds become one toast ("4 updates from the factory"), and at most three toasts are on screen at once. A toast says what happened in one line, and **Open** goes to the thing itself: a failed run opens its session, anything else opens the inbox scrolled to that item (or conflict). Browser and system notifications follow the same rules: a burst is one notification that updates in place.

Approvals and questions block an agent until you answer, so they also play a short chime (turn it off with **Sound when an agent needs you**), keep a toast on screen until you open or resolve them, put an amber dot on the tab icon, and make a background tab's title alternate with "⏳ Waiting on you".
