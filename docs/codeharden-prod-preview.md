# Prod preview

**Prod preview** builds a session's branch as the real package and runs it as a second copy of the app, on its own port and with its own data, while the app you are using keeps running. One switch replaces the routine of installing and building in a worktree by hand, quitting the app, and running the built command over your real data.

It exists for one kind of project: a checkout of this app's own repository (CodeHarden, or a fork of it). For every other project the switch isn't shown.

## 1. What it is, and when to use it

Use it to try a change to the app itself, the way it will really run, before it is released: a fix to sandboxes, sign-in, the server or the web app, anything that needs real providers, real settings or a real cloud account. (A change to the desktop app's own code isn't in it: the preview is the command-line app.) [Dev preview](dev-preview.md) can't do that: for this repository it runs the development server with the Fake provider and an empty home of its own.

| | Dev preview | Prod preview |
|---|---|---|
| What runs | The project's dev command (`pnpm dev`), with hot reload | The built package (`pnpm build`, then the built `cli.js`), as a release runs |
| Providers | The Fake provider | Real providers |
| Data | An empty home inside the worktree | Your choice: empty, a copy of your setup, or a copy that may also use your stored credentials |
| For | Any project with a dev command | Only a checkout of this app's own repository |
| Changes show | As files change | After a new build (switch it off and on again) |

## 2. Using it

**Switch it on.** At the top of a session, under **Dev preview**, switch **Prod preview** on. It asks first: **Build this branch and run it beside the app?** The question shows the three commands, the branch and its head commit, how many files differ from the project's base branch, the port it will use, where its home will be, and how to fill that home (section 3). **Allow and start** starts it; **Cancel** runs nothing. Nothing is remembered between starts: the question is asked every time.

**While it builds,** the strip shows **Building** and the step under way with its time so far:

| Step | What happens |
|---|---|
| Home | Its home is made (and filled, for a copy) |
| Install | `pnpm install --frozen-lockfile` in the session's worktree |
| Build | `pnpm build` in the session's worktree |
| Start | `node apps/cli/dist/cli.js --home <its home> --port <its port> --no-open`, then the app waits until it answers |

**Details** opens every step with its state, how long it took and its command, and the output (the last lines; **Full log** shows the rest, up to 2,000 lines, kept in memory only).

**When it fails,** the strip says which step failed and its exit code, and shows the last lines of the output. Nothing after that step runs.

**When it is ready,** the strip shows **Running**, **Open**, the version it reports (with "from source"), its port and its home. **Open** opens it signed in, in a new browser tab from the web app, or in your browser from the desktop app. The link carries the preview's own sign-in token, so it is handed out only at the click and only on this computer.

**Stop it** by switching it off. It asks **Stop the prod preview?** and whether to **Delete its home** (ticked by default). A home with your credentials is always deleted. A kept home can be reused at the next start (**Reuse the home kept from the last run**).

**Dev Servers** lists running prod previews at the top of the page, with their session, status, port and home, and **Stop** (which stops one and deletes its home).

**From the desktop app and from the web app** it works the same, on the computer that runs the app. From another device (network access) you see the state and the log and can stop a preview, but you can't start one or open its link.

**Time and disk.** In a test on a computer whose package cache already had every dependency: install 15 seconds, build 10 seconds, start 2 seconds. A first install on a computer without them takes minutes. It uses disk for the worktree's installed dependencies and build output (left in the worktree, ignored by git, reused next time), the preview's home, and for a copy, one clone of each of your projects (on the same disk, git shares the clone's history files with your checkout instead of copying them).

## 3. The three ways to fill its home

The preview's home is a folder of its own, beside the app's home and never inside it: for the installed app, `~/.codeharden-prod-previews/<session>/`.

| | What the preview has | What it can do |
|---|---|---|
| **Empty** (the default) | Nothing of yours. It starts with the first-run setup. | Anything a new install can. A project you add there is a folder it works in directly: its sessions make worktrees and branches in that repository, as any copy of the app would. |
| **Copy of my setup** | Your projects (each cloned into its folder), your settings, your Sandboxes settings, your automations (paused) and the Agents page's choices. No sessions, no history, no stored credentials. | Work in the clones. Push to and open pull requests on your projects' real remotes, with whatever sign-in the computer has outside the app (see section 7). |
| **Copy with my stored credentials** (a tick inside Copy) | The same, plus read-only use of your stored credentials and your GitHub sign-in. | Everything the installed app can do with them, under your account. Section 7 says what that means. |

## 4. How it stays apart from the app you are using

| | The risk | What the app does | What you see |
|---|---|---|---|
| **Database** | Two servers on one database corrupt it; a copy taken carelessly from a running database is broken. | **Prevents.** The preview always has its own home. A copy is taken through a read-only connection with SQLite's own snapshot (`VACUUM INTO`), which is consistent while the app keeps writing. The copy is migrated by the preview; your database never is. A branch older than your database, or with a diverging migration chain, can't get a copy (section 6). | The dialog says whether the copy will be migrated, or why Copy is unavailable. |
| **Duplicate background work** | Two instances running the same automations, factory, PM and orchestrator wake-ups, triage, follow-ups, sync reviews or dependency updates against the same repositories: double pull requests, comments, merges and spend. | **Prevents.** In a copy every project is in **Manual** mode (the factory off), each project's automation switch is off, every automation is **Paused** with no next run, and no session, factory loop, work item, inbox item, notice or orchestrator thread is copied, so nothing wakes up. GitHub's synced issues and pull requests come with the sync's position, so the first sync is not a flood of "new" issues. | The preview's project page shows **Manual**, the automations **Paused** and **off for this project**, and **Next: no scheduled runs**. |
| **Sessions and worktrees** | A copy that knows your sessions could resume their agents, archive them (removing their worktrees and branches), or work in your checkout. | **Prevents.** Sessions are not copied (not even read-only). Each project of a copy points at a clone inside the preview's folder, whose remote is the project's own remote. New sessions in the preview make worktrees and branches in the clone, never in your checkout. Deleting the preview's home deletes the clones. | Your checkout's `git worktree list` doesn't change. Projects that are not git repositories, or whose folder is gone, are archived in the copy and point at a folder that doesn't exist. |
| **Sandboxes and the runner image** | The preview stopping, waking, deleting or billing your live sandboxes; deleting your prepared Vercel image (this happened when a build ran over the real home). | **Prevents.** The preview has its own install id, so its sandboxes carry another label and neither instance lists, counts or cleans up the other's. No runner records or sandbox books are copied. The list of prepared runner images is emptied in the copy, so the preview never deletes an image it didn't make. | When a billing backend is on in a copy, the dialog says the preview's spend goes to its own ledger, which starts at $0 and which your installed app's cap doesn't see (the preview applies the same cap to its own ledger), and that an image the preview prepares stays on your Vercel team until it expires. |
| **Ports and local resources** | Port clashes; one instance taking over another's lock files or desktop features. | **Prevents.** Ports come from 43300–43349 (never 4417, 4317 or the development ports); its `server.json`, runner lock and logs are in its own home. Its Dev preview settings are not copied, so no dev preview starts in it until you confirm one there. The agents' browser starts with a temporary profile each time. The preview is the command-line app, not the desktop app, so it never takes the desktop app's single-instance lock or its `codeharden://` links. | The port on the strip. |
| **Credentials** | The preview using, changing or deleting your stored sign-ins. | **Prevents for honest code; can't prevent for hostile code.** See section 7 and the table there. | The tick, with its warning. |
| **Notifications and real effects** | The preview posting as you; the preview reachable from your network. | **Warns.** Network access is not copied, so the preview listens on this computer only. It shows notifications only in its own page. Anything it pushes, comments or opens on GitHub is real and under the account it uses, exactly as from the installed app. | The dialog says so when credentials are ticked. |
| **Previews of previews** | A preview starting more previews, or too many at once. | **Blocks.** A preview can't start a prod preview, and at most two run at once on the computer, one per session. | The switch is off with the reason. |
| **Crash and cleanup** | A preview left running, or a home with your credentials left on disk, after the app is quit or crashes. | **Prevents.** Quitting the app stops its previews. The preview watches the app that started it every 5 seconds and shuts itself and its runner down when that app is gone. At its next start the app asks any preview still answering to shut down, and deletes any home that had your credentials. Other homes are kept and offered for reuse or deletion. | A **Home kept from the last run** note on the strip. |

## 5. Where a copy is deliberately not the same as your app

- **Factory and automations are off.** To try one in the preview: open the project there, set its mode, switch its automations on, or resume an automation. Do it only if the installed app won't run the same work at the same time.
- **Sessions aren't there.** Start new ones in the preview.
- **Projects are clones.** Commit and push from the preview's sessions as usual; to bring work back, pull the branch in your own checkout.
- **Sandboxes, their ledger and books are its own.** Its spending starts at $0.
- **Its own install token and sign-in.** **Open** signs you in; the installed app's token never reaches it.
- **Dev preview settings, network access and its password, installed add-ons** (the Claude support dependency, models) are not copied: confirm, switch on or install them in the preview.

## 6. Database and state compatibility

Before Copy is offered, the app compares the branch's database migrations (`apps/server/drizzle/`) with the ones your database has had, by name.

| The branch, against your database | Copy | The dialog says |
|---|---|---|
| Same migrations | Offered | — |
| Branch is ahead | Offered | "The branch has N database migrations your database hasn't had. The copy is migrated when the preview starts; your database is untouched." |
| Branch is behind (a downgrade) | Blocked | "The branch is older than your database … Use an empty home, or update the branch from the base branch first." |
| Chains have forked | Blocked | "The branch's database migrations and your database's have gone different ways … Use an empty home, or update the branch from the base branch first." |
| Can't be read | Blocked | Why, and to use an empty home. |

The same comparison decides whether a kept home can be reused.

The app's own other stores:

| Store | Copied | Check |
|---|---|---|
| Sandbox compute ledger, sandbox books and records | No | Nothing to read: the preview starts its own. |
| `settings.json` | Yes | It must be readable by the installed app, or Copy is blocked. After the preview starts, the app reads the settings back from it; if the built code couldn't read them (it sets an unreadable file aside and starts from defaults), the preview is stopped and fails with "This build couldn't read your copied settings … Use an empty home, or update the branch." |
| Sandboxes settings (`harden-sandboxes.json`) | Yes, without the list of prepared images | The same: blocked when unreadable; read back after the start (the default place for new sessions and each backend's settings), stopped with the same message when it differs. When the build can't read it, it falls back to its defaults, in which every billing backend is off. |

There is no way, in this feature, to run a preview on your real home.

## 7. The credentials option

**What it reads.** Your stored credentials, read only: the keychain entries of the installed app (provider keys, the GitHub token fallback, the Vercel credential and the provider sign-ins for sandboxes), and your GitHub CLI sign-in. Anything the preview stores or removes stays in its memory; nothing is written to, rotated in or deleted from your keychain.

| Credential | Without the tick | With the tick |
|---|---|---|
| Keychain entries of the app | Not read: the preview keeps its secrets in memory only. | Read only; changes stay in the preview's memory. |
| GitHub CLI sign-in (`gh`, which keeps its own) | Hidden: the preview gets an empty GitHub CLI config folder, so it shows **Not signed in to GitHub**. | Used, as any program you run uses it. |
| Credential variables in your environment (`GH_TOKEN`, `GITHUB_TOKEN`, `VERCEL_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` and the like) | Removed from the preview's environment. | Passed, as to the installed app. |
| Provider CLIs' own sign-ins (Claude Code, Codex, Cursor) | Used: they belong to the computer, not to the app, and agents use them as in a terminal. | Used. |
| The app's install token | The preview makes its own; the installed one never reaches it. | The same. |
| Network access password | Not copied; network access is off in the preview. | The same. |

**The guards.**

- Asked on every start, never remembered.
- This computer only: a start from another device is refused.
- Refused for a session started by the factory, a PM, the orchestrator or an automation, for one that continues such work, and for a session on a GitHub issue whose author isn't trusted (or whose author couldn't be checked).
- When the branch changes protected files that are not on the base branch (the project's protected paths and the ones that are always protected), a second tick is required that names them; when what changed can't be told, too.
- The dialog shows the branch, the head commit and the number of changed files; a start is refused if the branch moved since.
- Every such start is recorded in the session's timeline, through the event log: when, from this computer, the branch, the head and the number of changed files. No path, token or value. A start that can't be recorded (a session with no turn yet) is refused.
- Only when the app keeps its credentials in the keychain; an app that keeps them in memory can't lend them.

**The plain warning.** The preview runs this branch's code as you. Code written to take your credentials can read your keychain, your GitHub sign-in and your files whether or not you tick the box, as any program you run can: the separation above is what the app's own code does, and holds only for code that follows it. Tick it only for code you would run yourself. Anything the preview pushes, comments, merges or opens on GitHub, and any sandbox it makes, is real and under your account. Its home is deleted when it stops.

## 8. Limits, and what was not verified

- A source build: it says "from source" and never updates itself. It is not the signed desktop app.
- Quitting the app stops its previews.
- Changes don't reload: switch it off and on to build again.
- Not available on Windows, for sessions that run in Docker or a cloud sandbox (their work isn't on this computer), or for sessions without a worktree of their own.
- A branch made before this feature is refused (its build wouldn't keep away from your credentials): update it from the base branch.
- A copy of a project with a large working tree takes the time and disk of a checkout of it.
- A Vercel runner image the preview prepares isn't deleted with its home; it expires.

**Tested only with scratch data**, never with a real home or real credentials: an empty home built, started, opened, listed and stopped with its home deleted while the base instance kept running; a failing build; a copy of a scratch setup (one project cloned, its automation paused, its mode Manual, no sessions, the settings read back); the masked token in the log; the preview stopping itself within seconds after its app was killed, and the home it left offered at the next start. All on macOS, with the Fake provider in the base instance.

**What your first real use exercises for the first time:** a copy of a real home (many projects, a real database, real Sandboxes settings with Vercel switched on), the credentials tick against the real keychain and a real `gh` sign-in, real providers and a real sandbox in the preview, a preview started from the installed desktop app, and opening the link from the desktop app.

## 9. For people who fork

Nothing to set. The feature recognises a checkout of the workspace by its root package's name, so it works in any fork. Homes go beside the fork's own home (`<home>-prod-previews`). A fork that renames the workspace package must keep `HARDEN_WORKSPACE_PACKAGE` in step, as for Dev preview's suggested settings.

## For developers: how it is built

- **Contracts:** `packages/contracts/src/harden-prod-preview.ts` (state, plan, requests, the timeline record, the protocol marker and the environment variables' names), round-trip tests in `packages/contracts/test/harden-prod-preview.test.ts`.
- **Server:** `apps/server/src/harden/prod-preview/`: `service.ts` (one per app, made on first use, like the Dashboard's), `run.ts` (one preview's steps, readiness through `/api/health`, stop through the preview's own `/api/shutdown`, then the process-family rule of the shared engine in `packages/providers/src/harden/dev-preview/`, then the built CLI's `stop --home` if a runner is left), `plan.ts`, `eligibility.ts`, `compat.ts`, `copy-db.ts` and `copy-home.ts`, `home.ts`, `git-facts.ts`, `record.ts`, `verify.ts`, `leftovers.ts`, `routes.ts` (`/api/harden/prod-preview`; start and link are this computer only).
- **Inside the built preview:** `secrets.ts` (`hardenPreviewSecrets`, from `CODEHARDEN_PREVIEW_SECRETS`: `none` or `read:<default|home mark>`) and `watchdog.ts` (`hardenPreviewWatchdog`, from `CODEHARDEN_PREVIEW_PARENT`). A branch must carry `HARDEN_PROD_PREVIEW_MARKER` in its copy of the contracts file, or the service refuses to build it.
- **Upstream call sites** (each in the drift guard): the route in `routes/api.ts`; the secret store, the watchdog and the stop on close in `server.ts`; the client field in `lib/api/client.ts`, `http-client.ts` and `mock/index.ts`; the contracts export.
- **Why a copy keeps only some tables** (`KEPT_TABLES` in `copy-db.ts`): every other table is emptied, so a table upstream adds later is left out of a copy by default. The copy is trimmed by the installed app, which knows its own schema, before the preview migrates it.
- **Choices against the original brief:** homes beside the app's home (the try-sandboxes home guard's rule) instead of inside it; projects cloned instead of pointed at your checkout (the owner's "dangerous states" list); "Allow and start" instead of "Save and allow" (nothing is saved); the fork stores checked after the start as well as before (only the built code can say whether it reads a file); the credentials separation described as holding for honest code only (upstream's keychain entries and `gh` are machine-wide); no change to the Vercel driver (separate homes and an emptied image list are enough).
- **Tests:** `apps/server/test/harden-prod-preview-*.test.ts` (scripted processes and `fetch`, real SQLite in temp folders, no real builds) and `apps/web/test/prod-preview.test.tsx`.
