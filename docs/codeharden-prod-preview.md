# Prod preview: plan and design

**Prod preview** builds a session's worktree as the real package and runs it as a second, separate instance of the app, beside the one you use, on a port of its own and over a home of its own. It replaces the by-hand routine of `pnpm install`, `pnpm build`, quitting the app and running `node <worktree>/apps/cli/dist/cli.js` over the installed home. User guide: [dev-preview.md › Prod preview](dev-preview.md#prod-preview).

This document is the plan, written before the code, and kept true to what ships. Where the code made a decision of the brief impossible or unsafe as written, the section says so, with the evidence and what was built instead.

## Goal

From the session strip, next to **Dev preview**: one switch that builds this session's branch, shows each step while it runs, and gives a link to the built app running on another port, while the installed app keeps running. It never runs on the installed app's home, port or processes, and it says before it starts what it will run, where, and with what.

## What it runs (decision 1)

Three fixed commands, the app's own text, never read from the repository and never stored:

| Step | Command (in the session's worktree) |
|---|---|
| install | `pnpm install --frozen-lockfile` |
| build | `pnpm build` |
| start | `node apps/cli/dist/cli.js --home <preview home> --port <port> --no-open` |

These are the two steps `scripts/harden/npm-release.mjs` runs before it packs the CLI, then the built CLI. They run through the person's shell, like Dev preview's commands (`spawnPreview`, the shared engine in `packages/providers/src/harden/dev-preview/process.ts`), each in its own process group and ended by the process-family rule (`stopFamily`, never a group as a whole, never a pid alone). The paths in the start command are quoted for a POSIX shell. **Windows is refused** in this version (the quoting and the stop path are only written for POSIX).

Real providers: the start command gets no `--fake`, and `CODEDEN_FAKE_PROVIDER` is not passed (the environment is the person's minus the app's own `CODEDEN_*` variables, as for every preview).

The port comes from a fixed range of its own, **43300–43349**, the first free one. The app's own port, 4417, 4317 and `pnpm dev`'s ports are outside it. The dialog shows the port it picked; the start takes it again if it is still free, otherwise the next.

Only projects whose worktree is a checkout of this product's workspace (`isHardenWorkspace`, the recognition in `services/harden/checkout.ts`) with an `apps/cli/package.json` are offered it: for any other project the switch is disabled with the reason.

## Homes (decision 2)

**Where.** `<app home>-prod-previews/<session id>/`, beside the app's home, not inside it: for the installed app, `~/.codeharden-prod-previews/<session id>/`. *Changed from the brief* ("under the app's data"): the try-sandboxes home guard established that a second server's home is never inside a real install's home, and the same rule applies here (`prod-preview/home.ts`, `prodPreviewHomeRefusal`, tested). The home is never inside a worktree (worktrees live inside the app's home).

**Never shared.** The service refuses a home with a live server or runner in it (its `server.json` or `runner/runner.json` names a live process), and the preview home is never the app's own home, the default home or upstream's.

### Empty (the default)

A new, empty folder. The preview's first run is the first-run setup. Its install id, install token, database, settings, ledger and keychain entries are its own.

### Copy of my setup (opt-in)

A point-in-time copy, made by this server (the installed app), before the preview starts:

| What | How | Why |
|---|---|---|
| `codeden.db` | `VACUUM INTO` from a **read-only** connection to the installed database: SQLite's own consistent snapshot of a live WAL database, never a file copy. Then, on the copy only, every table except `projects` and `__drizzle_migrations` is emptied (virtual tables through their own `DELETE`, their shadow tables left to them), every copied project gets its **kill switch on**, and the copy is vacuumed. | See "What a copied project points at" below. |
| `settings.json` | Copied as it is. | Your settings. |
| `harden-sandboxes.json` | Copied with its `snapshots` book emptied. | Decision 4. |
| `harden-sandbox-sign-in.json` | Copied only with the credentials tick. | It says which sign-ins exist. |
| Everything else | Not copied: `install-id`, `install-token`, `server.json`, `runner/`, `wt/`, `remote-access.json` (network access stays off), `dev-preview.json`, the compute ledger (`harden-sandboxes.db`), the sandbox books (created, handoffs, public links, placements, must-stop, holds), logs, artifacts. | Each belongs to the installed instance. |

The source is only ever opened read-only, and the copy is written only inside the preview home: a test checks that the source's bytes are unchanged after a copy.

**What a copied project points at.** The project rows keep their folder (`path`), so the preview opens your real project folders. *Chosen:* **no sessions are copied** (not hidden, absent): sessions, their runners, worktrees, branches, checkpoints, transcripts, automations, factory loops, GitHub sync state and the event log stay out of the copy. Why: a copied session names a worktree under the installed home and a runner record that names a live sandbox or container; a preview that knew them could archive the session (removing its worktree and deleting its branch), resume its sandbox (billing it), or run its agent. With none copied, the preview cannot touch a real session's worktree or branch. What the preview *can* do in a copied project is what any instance can: start new sessions, which make worktrees under the preview home and new branches in your repository (removing a preview home leaves those branches, and git's record of those worktrees, which `git worktree prune` clears). The kill switch keeps the factory, automations and other autonomous work from starting in the preview until you switch it off there.

**Sandboxes in a copy.** The preview has its own install id, so its sandboxes carry another install label, and `listOwn` (the only way the lifecycle, sweep and Sandboxes page list sandboxes) never includes the installed app's. It starts with no sandbox records and **its own ledger, which starts at $0**: what it spends is not counted by the installed app's spending cap, and its own cap starts again from nothing. The dialog says so whenever the copy has a billing backend switched on.

### Credentials (a tick inside Copy, off by default)

"Let this preview use my stored credentials (GitHub sign-in, provider tokens, Vercel)."

**How the preview is kept from them, and what that is worth.** The built server reads `CODEHARDEN_PREVIEW_SECRETS` (`hardenPreviewSecrets`, `apps/server/src/harden/prod-preview/secrets.ts`, one call site in `server.ts`):

| Value | The preview's secret store |
|---|---|
| `none` (Empty, and Copy without the tick) | In memory only: it reads nothing from the keychain and writes nothing there. |
| `read:default` or `read:<home mark>` (the tick) | Reads the installed home's entries (the fork's keys under that home's accounts, `keychain-namespace.ts`); every write and delete goes to memory, never to the keychain. |

Without the tick the preview also gets an empty `GH_CONFIG_DIR` (inside its home), so `gh auth token` finds no sign-in, and the variables `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `VERCEL_TOKEN`, `VERCEL_OIDC_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GEMINI_API_KEY` are removed from its environment.

*Changed from the brief* ("Its keychain entries are namespaced to that home, so no stored credential is visible to it"). **That promise can't be kept against the code being previewed**, and the UI and docs don't make it:

- The keychain namespace (`keychain-namespace.ts`) separates only the fork's sandbox keys. Upstream's own keys (`github.token`, `anthropic.apiKey`, `openai.apiKey`, `gemini.apiKey`, `elevenlabs.apiKey`) are one shared entry per key for every server of this product on the computer, and GitHub's sign-in is `gh auth token`, machine-wide. A build that ignores `CODEHARDEN_PREVIEW_SECRETS` reads all of them.
- More generally, the preview is code from the session's branch, run as you. Any code you run can read your keychain entries of this service, `gh`'s sign-in, your provider CLIs' logins and the installed home itself. No setting of the app can prevent that; only not running the code does.

So the separation above is what **honest code** does: a build of a branch that contains this feature uses no credential of yours unless you tick the box. Against a branch whose code was written to take them, nothing in the app protects you: that is the same as Dev preview ("it runs the repository's code as you, with no approvals"), and the dialog says it in those words. To make the first part hold at least for honest code, **a branch without this feature is refused**: the service looks in the worktree for the protocol marker (`HARDEN_PROD_PREVIEW_PROTOCOL` in `packages/contracts/src/harden-prod-preview.ts`) and, without it, says "This branch was made before Prod preview; update it from the base branch first."

The agents in a preview use this computer's provider sign-ins (Claude Code's own login and the like), as a terminal does. Those are not the app's stored credentials and the tick doesn't govern them.

**The tick's rules** (`prod-preview/eligibility.ts`, tested):

- Asked on every start, never remembered: the start request carries it, and nothing stores it.
- This computer only: a start from another device is refused, whatever it asks for.
- Refused for a session started by the factory, a PM or the orchestrator, or an automation (`startedBy.kind` other than `user`, an `automationRunId`, or a fork of such work, `forkedFrom.startedBy`), and for a session on a GitHub issue whose author isn't trusted (the triage rule, `issueAuthorTrust`; when trust can't be checked, refused).
- Refused when the branch changes protected paths that aren't on the default branch (the project's `protectedPaths` and the always-protected ones, `harden/dashboard/sensitive.ts`), unless a second, named acknowledgement is ticked; when what changed can't be told, the acknowledgement is required too.
- The dialog shows the branch, the head commit and how many files differ from the default branch; the start names the head it was shown and is refused if the head moved.
- Recorded in the event log: a notice item in the session's timeline (code `harden_prod_preview`, through `agent.item.completed`, like the sandbox notes): when, from this computer, the branch, the head and the number of changed files. No path, token or value. A start whose record can't be written (the session has no turn yet) is refused.
- A copy with credentials is always deleted when the preview stops.

## Compatibility (decision 3)

Before Copy is offered, `prod-preview/compat.ts` compares migrations by name: the built branch's folders in `apps/server/drizzle/` with the names in the installed database's `__drizzle_migrations` (read through a read-only connection).

| The branch, against the installed database | Copy | The dialog says |
|---|---|---|
| Same migrations | Offered | — |
| Ahead (the installed list is the start of the branch's) | Offered | The copy is migrated to the branch's schema when the preview starts; your database is untouched. |
| Behind (the branch's list is the start of the installed one) | **Blocked** | The branch is older than your database (a downgrade). Use an empty home. |
| Forked (neither is the start of the other) | **Blocked** | The branch's migrations and your database's have diverged. Use an empty home. |
| Can't be read (no migrations folder, an applied migration without a name, the database can't be opened) | **Blocked** | Why, and use an empty home. |

The fork's own stores:

| Store | Copied | Check |
|---|---|---|
| Compute ledger `harden-sandboxes.db` (schema version in its `meta`) | No | Nothing to read: the preview makes its own. |
| Sandbox records and books (created book, handoffs, links, placements, must-stop, holds) | No | Nothing to read. |
| `settings.json` | Yes | Before: this build must read it (`Settings`), else Copy is blocked. After the start: the preview server sets an unreadable file aside as `settings.json.invalid-*` and starts from defaults; the service looks for that file and reads `/api/settings` back, and when a value you had isn't what the preview reports, it **stops the preview** and fails with the reason ("This build couldn't read your copied settings; use an empty home"). |
| `harden-sandboxes.json` | Yes, without `snapshots` | Before: this build must read it (`HardenSandboxesSettings`), else Copy is blocked. After the start: `defaultBackend` is read back from `/api/harden/sandboxes/settings`, with the same stop and reason when it differs. |

*Changed from the brief* (check the stores "the same way" before offering): whether code from a branch can read a file can only be known by running that code; the before-check covers what this build can tell, and the after-check stops a preview that couldn't. Both stores fall back to safe defaults when they can't read a file (every billing backend off), so nothing runs in between with half-read settings.

There is no "run on my real home" anywhere in this feature.

A **kept home** (one you chose not to delete at the last stop) can be reused: the same migration check runs against that home's database, and the same blocks apply.

## The Vercel runner image (decision 4)

What happened: the build ran over the installed home, so it read the installed app's snapshot book, prepared an image for its own recipe digest and deleted the installed app's image (the driver keeps one per region and deletes the others in its book).

What prevents it now, without a driver change: the book lives in the home's `harden-sandboxes.json`, and a preview never has the installed app's book. Empty has no book; Copy empties `snapshots` in the copy. So a preview never deletes an image it didn't make, and the installed app never sees (or deletes) the preview's. The image a preview prepares stays on your Vercel team after the preview home is deleted, until it expires: the dialog says so when Vercel is switched on in a copy. *Chosen over* "keep the two most recent digests per region": that would change the installed app's own driver behaviour for a case this design no longer produces.

## The strip and the flow (decision 5)

On a session's strip, after Dev preview: **Prod preview**, a switch with its own status.

- **Switching it on** opens the confirmation: the three commands, the branch and head, the number of changed files, the port, the home (Empty, Copy of my setup, or Reuse the kept home, each disabled with its reason when it can't be used), the credentials tick and the protected-paths acknowledgement, the compatibility note, the sandbox spend note, and the plain statement of what runs as whom. **Allow and start** starts it; **Cancel** runs nothing. *Changed from "Save and allow":* there is nothing to save (the commands are the app's own and fixed, the choices are asked each time), so the button says what it does. Like Dev preview's, the question is the only way to a start, and only on this computer.
- **While it builds:** each step (install, build, start) with its state (waiting, running, done, failed, skipped) and its duration, and **Details**, which opens the steps with the last lines of output and **Full log** (the last 2,000 lines, in memory only, never written to a file or an event).
- **On failure:** the failing step, its exit code and its last lines on the strip.
- **When ready:** **Open**, the version it reports (`/api/health`, with "from source"), its port, its home mode, and the switch to stop it. **Open** asks the server for the link with the preview's install token (this computer only; the token is never in the state another device reads) and opens it: in the desktop app through the same `openExternal` as Dev preview links, in a browser in a new tab cut off from the app's page (`opener` cleared).
- **Switching it off** asks "Delete its home?" (default yes; always yes, and not askable, for a copy with credentials), stops it and deletes the home when asked.
- **Limits:** one per session; at most **2** at once on the computer (building, starting or running), with the message "Two prod previews are running already. Stop one first."
- **Dev Servers** lists prod previews in a section of their own, with the session, the status, the port, the home mode and **Stop** (which stops and deletes the home, like the switch's default).

**Stopping**, in order: the preview's own `POST /api/shutdown` with `stopRunner: true` and its install token (read from its home), up to 10 seconds; then the process-family rule on what is left of the start command's family; then, if the home's runner lock still names a live runner, the built CLI's own `stop --home <preview home>`. When the app quits, every prod preview is asked to shut down and then ended at once. After a crash of the app, its next start looks in `<app home>-prod-previews/*/` for a home with a live server and asks that server to shut down with its own token.

## Where it works (decision 6)

From the web app and the desktop app of the instance running on this computer. From another device: the state and the log are shown and a preview can be stopped; it can't be started and its link isn't given out.

**Sessions in a sandbox (Docker or a cloud backend): refused** with the reason. Their worktree isn't on this computer. *Chosen over* building the pushed branch into a local scratch checkout: that would build code that may not match what the session has, add a fetch path, and a session's own worktree is what the owner wants to test. Use a session on this computer for the branch.

Also refused: a session without a worktree of its own, a read-only or stopped session's worktree that is gone, Windows.

## Limits stated in the UI and docs (decision 7)

- A development aid: the preview is a source build. It reports "from source" and never updates itself (the launcher never switches a source checkout).
- It is not the signed desktop app.
- Closing the installed app stops its previews.
- It runs the branch's code as you; see the credentials section.

## Threat notes for the credentials tick

| Threat | What stands against it | What doesn't |
|---|---|---|
| An agent's code in the branch takes your tokens. | Nothing in the app, with or without the tick: the code runs as you. The dialog says so. | — |
| Honest code uses your credentials by accident (a test run creates real sandboxes, pushes). | The tick, off by default, asked every time, and the empty `GH_CONFIG_DIR` and stripped variables without it. | A branch that predates the feature (refused). |
| A session started by the factory, an automation or an untrusted issue gets your credentials through a person's click. | The tick is refused for those sessions. | A person who starts a session themselves and pastes untrusted text into it. |
| A branch quietly changes security-relevant files (`scripts/harden/`, workflows, the keychain code). | Protected paths need a second, named acknowledgement. | Changes outside the protected list. |
| The preview stops, deletes or bills the installed app's sandboxes. | Own install id; no sessions, runner records or books copied; own ledger. | Its own new sandboxes bill your team (stated). |
| The preview changes your real data. | Copy is read-only on the source; the preview's home is elsewhere; copied projects start with the kill switch on. | New branches it makes in your repositories. |
| Another device starts a preview or gets its link. | Start and Open are this computer only; the state carries no token. | — |
| The record of a credentials start is lost. | It goes through the event log; a start whose record can't be written is refused. | — |

## Contracts

`packages/contracts/src/harden-prod-preview.ts`: the protocol marker and the environment variable's name, the home modes, step and status enums, `ProdPreviewState`, `ProdPreviewPlan` (what the dialog shows), `StartProdPreviewRequest`, `StopProdPreviewRequest`, `ProdPreviewLog`, `ProdPreviewList`, `ProdPreviewLink`, and the notice record. Round-trip tests in `packages/contracts/test/harden-prod-preview.test.ts`.

## Server

`apps/server/src/harden/prod-preview/`: `home.ts` (where homes go, the guard, deleting), `secrets.ts` (the built server's side), `compat.ts`, `copy.ts`, `git-facts.ts` (branch, head, changed files), `eligibility.ts`, `record.ts`, `run.ts` (one preview's steps and stop), `service.ts`, `leftovers.ts`, `routes.ts` (`/api/harden/prod-preview`). Upstream files change by one line each, registered in the drift guard: the route in `routes/api.ts`, the secret store and the stop on close in `server.ts`, and the API client's field in `lib/api/client.ts`, `http-client.ts` and `mock/index.ts`.

## Out of scope

- Building from a pushed branch for sandboxed sessions.
- Windows.
- Deleting a preview's Vercel image when its home is deleted.
- Copying sessions, transcripts or history.
- Remembering any choice of the dialog.
- Running the preview over the installed home, ever.
