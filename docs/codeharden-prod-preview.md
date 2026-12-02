# Prod preview

**Prod preview** builds one commit of a session's branch as the real package and runs it as a second copy of the app, on its own port and with its own data, while the app you are using keeps running. One switch replaces the routine of installing and building in a worktree by hand, quitting the app, and running the built command over your real data.

It exists for one kind of project: a checkout of this app's own repository (CodeHarden, or a fork of it). For every other project the switch isn't shown.

## 1. What it is, and when to use it

Use it to try a change to the app itself, the way it will really run, before it is released: a fix to sandboxes, sign-in, the server or the web app, anything that needs real providers, real settings or a real cloud account. A change to the desktop app's own code isn't in it: the preview is the command-line app. [Dev preview](dev-preview.md) can't do this: for this repository it runs the development server with the Fake provider and an empty home of its own.

| | Dev preview | Prod preview |
|---|---|---|
| What runs | The project's dev command (`pnpm dev`) in the worktree, with hot reload | One commit, checked out in a folder of its own, built (`pnpm build`) and started as a release runs |
| Providers | The Fake provider | Real providers |
| Data | An empty home inside the worktree | Your choice: empty, a copy of your setup, or (when switched on in Settings) a copy that may also use your stored credentials |
| For | Any project with a dev command | Only a checkout of this app's own repository |
| Changes show | As files change | After a new start, from a new commit |

## 2. Using it

**Switch it on.** At the top of a session, under **Dev preview**, switch **Prod preview** on. It asks first: **Build this branch and run it beside the app?** The question shows the commit it will build (the session's head commit now), how many files that commit changes from the project's base branch (counted from the base branch on the project's remote, at the commit named), the three commands, the port, where its home will be, and how to fill that home (section 3). **Allow and start** starts it; **Cancel** runs nothing. Nothing is remembered between starts.

**Exactly that commit is built.** The app clones the repository into a build folder of the preview's own (with a copy of the repository's objects, not a link to them), checks the commit out there and builds there, never in the session's worktree: what an agent changes in the worktree afterwards, and uncommitted work, isn't in the build. A commit that contains a symbolic link is refused, since a link could point back into the worktree or anywhere else on your computer; this repository has none. If the branch moved between the question and the start, the start is refused. The strip and **Details** show the commit that was built.

**While it builds,** the strip shows **Building** and the step under way with its time so far:

| Step | What happens |
|---|---|
| Home | Its home is made (and filled, for a copy); the commit is checked out into its build folder |
| Install | `pnpm install --frozen-lockfile` in the build folder. The dependencies' install scripts run, as in the release build, without any stored credential (section 7) |
| Build | `pnpm build` in the build folder |
| Start | `node apps/cli/dist/cli.js --home <its home> --port <its port> --no-open`, then the app waits until it answers |

Each step is started directly, not through your shell, so nothing your shell profile sets (`~/.zshenv`, `~/.zprofile` and the like) is added to it; `pnpm` and `node` are found on the app's own `PATH`.

**Details** opens every step with its state, how long it took and its command, and the output (the last lines; **Full log** shows the rest, up to 2,000 lines, kept in memory only). A sign-in token the built app prints is masked in the log.

**When it fails,** the strip says which step failed and its exit code, and shows the last lines of the output. Nothing after that step runs.

**When it is ready,** the strip shows **Running**, **Open**, the version it reports (with "from source"), the commit, its port and its home. **Open** opens it signed in: a new browser tab from the web app, your browser from the desktop app. The link carries the preview's own sign-in token, so it is handed out only at the click and only on this computer.

**Stop it** by switching it off. It asks **Stop the prod preview?** and whether to **Delete its home** (ticked each time; a home that had your credentials is always deleted). A kept home can be reused at the next start (**Reuse the home kept from the last run**); its build folder is always made again.

**Dev Servers** lists running prod previews at the top of the page, with their session, status, port and home, and **Stop** (which stops one and deletes its home).

**From the desktop app and from the web app** it works the same, on the computer that runs the app. From another device (network access) you see the state and the log and can stop a preview, but you can't start one or open its link.

**Time and disk.** In a test on a computer whose package cache already had every dependency: install 15 seconds, build 10 seconds, start 2 seconds. A first install on a computer without them takes minutes. Each start makes a fresh build folder (a checkout that shares the repository's history files, and its own installed dependencies, which the package cache links rather than copies where it can). A copy also needs twice the size of your database free, and a checkout of each of your projects.

## 3. The three ways to fill its home

A preview's folder is inside the app's home, in `harden-prod-previews/<session>/` (for the installed app, `~/.codeharden/harden-prod-previews/<session>/`): its home, its build folder and, for a copy, its project clones. Being inside the app's home, they are under the same approval guard as the app's own files: an agent of the installed app is asked about before it reads or writes there, at every permission level.

| | What the preview has | What it can do |
|---|---|---|
| **Empty** (the default) | Nothing of yours. It starts with the first-run setup. | Anything a new install can. A project you add there is a folder it works in directly: its sessions make worktrees and `codeden/…` branches in that repository, which stay there after the preview is stopped (remove the branches yourself; `git worktree prune` clears the worktree records). |
| **Copy of my setup** | Your projects (each cloned into the preview's folder), your settings, your Sandboxes settings, your automations (paused) and the Agents page's choices. No sessions, no history, no stored credentials. | Work in the clones. Push to and open pull requests on your projects' real remotes, with whatever sign-in the computer has outside the app (section 7). |
| **Copy with my stored credentials** | The same, plus read-only use of your stored credentials and your GitHub sign-in, in the built server only. Off until switched on in **Settings › Dev previews** (section 7). | Everything the installed app can do with them, under your account. |

## 4. How it stays apart from the app you are using

| | The risk | What the app does | What you see |
|---|---|---|---|
| **Database** | Two servers on one database corrupt it; a copy taken carelessly from a running database is broken; copying a large database blocks the app. | **Prevents.** The preview always has its own home. A copy is taken in a worker thread through a read-only connection with SQLite's own snapshot (`VACUUM INTO`), consistent while the app keeps writing and without holding up the app. It is refused unless twice the database and 256 MB are free. The copy is migrated by the preview; your database never is. A commit older than your database, or with a diverging migration chain, can't get a copy (section 6). | The dialog says whether the copy will be migrated, or why Copy is unavailable. |
| **Duplicate background work** | Two instances running the same automations, factory, PM and orchestrator work, triage or follow-ups against the same repositories: double pull requests, comments, merges and spend. | **Prevents what starts by itself.** In a copy every project is in **Manual** mode (the factory off), each project's automation switch is off, every automation is **Paused** with no next run, and no session, factory loop, work item, inbox item or notice is copied. In every preview, each project's **automatic work from GitHub** is off until you turn it on in the preview: while it is off the preview doesn't poll that project's GitHub, so no new issue or pull request arrives by itself, and doesn't wake or start that project's PM. **Sync now** on a project's GitHub tab still fetches once when you press it; what it brings in wakes no PM while the project is off. A kept home that is reused starts with every project's switch off again; the modes and automations you changed in it stay as you left them. These holds are code of the branch that is built: the app refuses a commit made before them (section 8), but a branch that changes that code changes what its preview does. | The preview's project page shows **Manual**, the automations **Paused** and off for the project, and no next run. The preview's **Settings › Dev previews** has a **This prod preview** section listing each project with its switch, all off. When a kept home is offered, the dialog says the switches start off and the rest stays as left. |
| **Sessions and worktrees** | A copy that knows your sessions could resume their agents, archive them (removing their worktrees and branches), or work in your checkout. | **Prevents for a copy.** Sessions are not copied. Each project of a copy points at a clone inside the preview's folder, whose remote is the project's own remote: new sessions make worktrees and branches in the clone, never in your checkout, and the clones go with the home. **Not for Empty:** a project you add there is your real folder (section 3). | Your checkout's `git worktree list` doesn't change with a copy. Projects that are not git repositories, or whose folder is gone, are archived in the copy and point at a folder that doesn't exist. |
| **Sandboxes and runner images** | The preview stopping, waking, deleting or billing your live sandboxes; replacing your runner images. | **Prevents.** The preview has its own install id, so its sandboxes carry another label and neither instance lists, counts or cleans up the other's; no runner records or sandbox books are copied. A cloud backend's list of prepared images is emptied in the copy, so a preview never deletes an image it didn't make. The preview's Docker runner image has a tag of its own (`<version>-preview-<id>`), so it never replaces the installed app's. | When a billing backend is on in a copy, the dialog says the preview's spend goes to its own ledger, which starts at $0, under the same cap setting, and which your installed app's cap doesn't see; and that an image the preview prepares for a cloud backend stays on your account until it expires. |
| **Ports and local resources** | Port clashes; one instance taking another's lock files, desktop features or files. | **Prevents for the app's own files:** ports from 43300–43349 (never 4417, 4317 or the development ports); its `server.json`, runner lock and logs in its own home; its Dev preview settings not copied; the agents' browser starts with a temporary profile each time; the preview is the command-line app, never the desktop app's single-instance lock or its `codeharden://` links. **Shared, as by any copy of the app on this computer:** the default folder new projects are cloned into (`~/codeharden-projects`), and the provider configuration the Agents and Memory pages edit (`~/.claude` and the like): a change there in the preview changes it for the installed app too. | The port on the strip. |
| **The installed app itself** | An agent in the preview, steered by an issue's text, reading the installed app's install token (or its runner lock, its remote access store, its database) and driving the installed app with it: running its sessions, approving its own requests, switching the credentials option on. | **Prevents for the app's own code, can't for hostile code.** The preview's approval guard covers the installed app's whole home, not only the preview's: an agent in the preview is asked before it reads, writes, lists or searches anything there, at every permission level, Full included. The preview's own home is inside it and stays guarded; the preview's sessions' worktrees stay theirs. Separately, the installed app switches the credentials option on, and starts a preview with credentials, only after you choose **Allow** in a dialog it shows on this computer's screen (section 7), so a request carrying its token is not enough. The guard is code of the branch that is built: a branch that changes the approval guard needs the second tick before it runs with your credentials (section 7), and hostile code doesn't ask before it reads a file. | An approval request in the preview naming the installed app's home. The dialog on your screen. |
| **Credentials** | The preview using, changing or deleting your stored sign-ins. | **Prevents for the app's own code, can't for hostile code.** Section 7. | The tick, off in Settings by default. |
| **Notifications and real effects** | The preview posting as you; the preview reachable from your network. | **Warns.** Network access is not copied, so the preview listens on this computer only. It shows notifications only in its own page. Anything it pushes, comments or opens on GitHub is real and under the account it uses, exactly as from the installed app. | The dialog says so. |
| **Previews of previews** | A preview starting more previews, or too many at once. | **Blocks.** A preview can't start a prod preview, and at most two run at once per app (one per session). | The switch is off with the reason. |
| **Crash and cleanup** | A preview left running, or a home with your credentials left on disk, after the app is quit or crashes. | **Prevents.** Quitting the app stops its previews. A preview watches the app that started it every 5 seconds and shuts itself and its runner down when that app is gone. At its next start the app asks any preview still answering to shut down, waits until it has, and deletes any home that had your credentials; other homes are kept and offered for reuse or deletion. | A **Home kept from the last run** note on the strip. |

## 5. Where a copy is deliberately not the same as your app

- **Factory, automations and automatic work from GitHub are off.** To try them in the preview: in the preview's **Settings › Dev previews › This prod preview**, switch a project's **Automatic work from GitHub** on (it then polls that project's GitHub and its PM can be woken, as in the installed app); open the project there and set its mode, switch its automations on, or resume an automation. **Sync now** fetches GitHub once without any of this. Do it only for a project the installed app won't work on at the same time: two apps polling one repository act on the same issues and pull requests. The switch is per preview and per project, kept in the preview's home, and on this computer only.
- **Sessions aren't there.** Start new ones in the preview.
- **Projects are clones.** Commit and push from the preview's sessions as usual; to bring work back, pull the branch in your own checkout.
- **Sandboxes, their ledger and books are its own.** Its spending starts at $0.
- **Its own install token and sign-in.** **Open** signs you in. The installed app's token isn't given to it; the file that holds it is in your home folder, where the preview's agents are asked before they read it (section 4, "The installed app itself").
- **Dev preview settings, network access and its password, installed add-ons** (the Claude support dependency, models) are not copied: confirm, switch on or install them in the preview.

## 6. Database and state compatibility

Before Copy is offered, the app compares the commit's database migrations (`apps/server/drizzle/` in that commit) with the ones your database has had, by name and by content: your database records the hash of each migration's text when it is applied, and a migration the branch edited under the same name counts as a fork.

| The commit, against your database | Copy | The dialog says |
|---|---|---|
| Same migrations | Offered | — |
| Commit is ahead | Offered | "The branch has N database migrations your database hasn't had. The copy is migrated when the preview starts; your database is untouched." |
| Commit is behind (a downgrade) | Blocked | "The branch is older than your database … Use an empty home, or update the branch from the base branch first." |
| Chains have forked | Blocked | "The branch's database migrations and your database's have gone different ways … Use an empty home, or update the branch from the base branch first." |
| The branch edited a migration your database had | Blocked | "The branch changed the database migration <name>, which your database already had … Use an empty home, or update the branch from the base branch first." |
| Can't be read | Blocked | Why, and to use an empty home. |

The same comparison decides whether a kept home can be reused; a kept home whose database exists but can't be read is refused.

The app's own other stores:

| Store | Copied | Check |
|---|---|---|
| Sandbox compute ledger, sandbox books and records | No | Nothing to read: the preview starts its own. |
| `settings.json` | Yes | A file that exists must be readable by the installed app (valid JSON that fits its settings), or Copy is blocked. After the preview starts, the app reads the settings back from it; if the built code couldn't read them (it sets an unreadable file aside and starts from defaults), the preview is stopped and fails with "This build couldn't read your copied settings … Use an empty home, or update the branch." |
| Sandboxes settings (`harden-sandboxes.json`) | Yes, without the list of prepared images | The same: blocked when unreadable; read back after the start (the default place for new sessions and each backend's settings), stopped with the same message when they differ. When the build can't read the file it falls back to its defaults, in which every billing backend is off. |

There is no way, in this feature, to run a preview on your real home.

## 7. The credentials option

**Off until you switch it on.** **Settings › Dev previews › Prod preview: offer my stored credentials**, on this computer only. Until then the tick in the dialog is disabled with that reason.

**Allowed on your screen, not only in the page.** Switching the option on, and every start with the tick, are asked again in a dialog of macOS's own that the app's server shows on this computer's screen; nothing happens until you choose **Allow** there (Cancel, Return or two minutes without an answer is a no). The app's page and anything else that holds the app's install token (a script, an agent that read the token) send the same requests, so a request alone is not enough. Switching the option off needs no dialog. Where the app can't show this dialog (Linux), the option can't be switched on.

**On macOS, read this first.** Your stored credentials are in the login keychain. Items the installed app created may be readable without a prompt only by the program that created them (the desktop app, or the `node` that runs the installed package). The preview's server runs under the `node` on your path. If that is a different program, macOS asks whether `node` may use the item: **Allow** lets this one read happen; **Always Allow** would let every program run with that `node`, any script included, read the item from then on without asking. Choose Allow, or Deny. This was not tested on a real keychain (section 8).

**What it reads, and when.** The built server only, when it starts: your stored credentials (provider keys, the GitHub token fallback, cloud backend credentials and the provider sign-ins for sandboxes) read only, and your GitHub CLI sign-in. Anything the preview stores or removes stays in its memory; the app's own code never writes, rotates or deletes your keychain items.

**What each process is handed.** Install and build, with or without the tick, are started without a shell and get only a short list of named variables (path, home, locale, temp folders, tool folders), an empty GitHub CLI configuration, and an empty folder for zsh's startup files, so a zsh a build script starts doesn't read your `~/.zshenv`. The built server without the tick gets the same short list. With the tick it gets the environment the installed app gives its own sessions. What the preview's server starts in turn (its runner, its agents, their terminals) gets the server's environment, and an agent's terminal runs your login shell as in the installed app: **anything your shell profile exports (`export GH_TOKEN=…` in `~/.zprofile`, say) reaches the preview's agents and terminals, with or without the tick**, as it reaches the installed app's.

| Credential | Without the tick | With the tick |
|---|---|---|
| The app's keychain items | Not read: the preview keeps its secrets in memory only. | Read only, by the built server; changes stay in its memory. |
| GitHub CLI sign-in (`gh`, which keeps its own) | Hidden from the server's own GitHub calls (an empty GitHub CLI config folder, so the preview shows **Not signed in to GitHub**) and from install and build. An agent's terminal is signed in when your shell profile exports a token or points `gh` elsewhere. | Used, as by any program you run. |
| Variables in the app's environment (`GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*`, `NPM_TOKEN`, `SSH_AUTH_SOCK`, `ANTHROPIC_API_KEY` and every other variable not on the short list) | Not passed to install, build or the server. Those your shell profile sets still reach agents' terminals (above). | Passed to the server, as to the installed app's own sessions; never to install or build. |
| Files in your home folder (`~/.npmrc`, `~/.ssh` keys, git credential helpers such as the macOS keychain helper, `~/.netrc`, your shell profile) | **Not hidden.** Every step runs as you with your home folder: an install script can read `~/.npmrc`, `git push` from the preview can use your SSH keys or a credential helper, and code on the branch can read these files. | The same. |
| Provider CLIs' own sign-ins (Claude Code, Codex, Cursor) | Used: they belong to the computer, not to the app, and agents use them as in a terminal. | Used. |
| The installed app's install token | Not given to the preview; the file that holds it is in your home folder, where the preview's agents are asked before they read it (section 4). | The same. |
| Network access password | Not copied; network access is off in the preview. | The same. |

**The guards.**

- Off until switched on in Settings and allowed in the dialog on your screen; then asked on every start, in the app and again on your screen, never remembered.
- This computer only: a start from another device is refused. macOS only (above).
- Only with an app that keeps its credentials in the keychain.
- Refused for a session started by the factory, a PM, the orchestrator or an automation, for one that continues such work, and for a session on a GitHub issue whose author isn't trusted (or whose author couldn't be checked).
- When the commit changes, compared with the base branch read from the project's remote, any protected path (the project's own, the always-protected ones), a file that handles credentials (the app's secret store, keychain, GitHub sign-in, sandbox sign-in and driver code, the CLI, the server's entry, Prod preview's own code), a file that keeps the preview's agents away from the installed app (the approval guard, the session launcher, the holds on automatic work), or a file that decides what installs, builds and runs (every `package.json`, lockfile, `pnpm-workspace.yaml`, `.npmrc`, `.yarnrc`, `.pnpmfile.cjs`, `.env*`, `tsconfig*.json`, any `*.config.*` such as the bundler's and Vite's, and the scripts in `scripts/` and in each app's and package's `scripts/`), a second tick naming them is required; when what changed can't be told, too. A base branch name git could read as an option counts as "can't be told". The list covers what this repository's build reads today; a build step added somewhere else isn't on it until the list is updated.
- The dialog shows the commit, the base commit and the number of changed files; a start is refused if the branch moved since. The app reads the base branch again at the start and refuses a base commit that is neither that commit nor one before it (the head itself, say, which would make nothing count as changed).
- Every such start is recorded in the session's timeline, through the event log: when, from this computer, the branch, the commit and the number of changed files. No path, token or value. A start that can't be recorded (a session with no turn yet) is refused.

**The plain warning.** The preview runs this commit's code as you. The app's own code only reads your credentials, but code written to take them can read your keychain, your GitHub sign-in and your files whether or not you tick the box, as any program you run can; the separations above hold for code that follows them. Tick it only for code you would run yourself. Anything the preview pushes, comments, merges or opens on GitHub, and any sandbox it makes, is real and under your account. Its home is deleted when it stops.

## 8. Limits, and what was not verified

- A source build: it says "from source" and never updates itself. It is not the signed desktop app.
- Quitting the app stops its previews. Stopping a preview while its home is being copied stops before the next project, but a clone already under way runs to its end or its time limit (10 minutes) first.
- Changes don't reload: a new start builds a new commit.
- Not available on Windows, for sessions that run in Docker or a cloud sandbox (their work isn't on this computer), or for sessions without a worktree of their own.
- A commit made before this version of the feature is refused (its build wouldn't keep away from your credentials, your GitHub work or the installed app's home): update the branch from the base branch. A commit with a symbolic link is refused.
- The holds on automatic work and the guard on the installed app's home are the built branch's own code. The app checks that the commit is of this version, not that the branch left that code as it was; a branch that changes the guard needs the second tick only for a start with credentials.
- The dialog on your screen stops a request that only carries the app's token. A program that macOS lets control this computer (one you granted Accessibility access, such as a terminal app, and what runs inside it) could click it. Only on macOS; on Linux the credentials option can't be switched on.
- A Vercel runner image the preview prepares isn't deleted with its home; it expires. A preview's Docker runner image stays in Docker until you remove it.
- A preview in Empty mode leaves its branches and worktree records in a repository you added to it.

**Tested only with scratch data**, never with a real home or real credentials: an empty preview built, started, opened, listed and stopped with its home deleted while the base instance kept running; a failing build; a copy of a scratch setup (one project cloned, its automation paused, its mode Manual, no sessions, the settings read back); the masked token in the log; the preview stopping itself within seconds after its app was killed, and the home it left offered at the next start. After the build moved to its own folder, the copy to a worker and the homes into the app's home, one more scratch run: a copy built from the approved commit, checked out detached in the preview's build folder with nothing registered in the project's repository, the database copied in the worker, the preview answering, then stopped with its home deleted. All on macOS, with the Fake provider in the base instance.

The approval guard's second reading, the steps started without a shell, the refusal of symbolic links, the base check and the migration hashes are tested against the classifier, real processes with a home folder of the test's own, and real git repositories in temp folders. The dialog on the screen is tested with its command scripted: it was never shown on a real screen in testing.

**What your first real use exercises for the first time:** a copy of a real home (many projects, a real database, real Sandboxes settings with Vercel switched on); the credentials option against the real keychain, including whether macOS asks about `node`, and the dialog on your screen; a real `gh` sign-in; real providers and a real sandbox in the preview, with an agent there asking before it reaches the installed app's home; a start from the installed desktop app and opening the link there.

## 9. For people who fork

Nothing to set. The feature recognises a checkout of the workspace by its root package's name, so it works in any fork, and keeps previews inside the fork's own home (`<home>/harden-prod-previews/`). A fork that renames the workspace package must keep `HARDEN_WORKSPACE_PACKAGE` in step, as for Dev preview's suggested settings.

## For developers: how it is built

- **Contracts:** `packages/contracts/src/harden-prod-preview.ts` (state, plan, requests, the setting, the timeline record, the protocol marker, the variables' names and the sensitive globs), round-trip tests in `packages/contracts/test/harden-prod-preview.test.ts`.
- **Server:** `apps/server/src/harden/prod-preview/`: `service.ts` (one per app, made two seconds after the app starts so the leftover sweep runs; starts and stops queued one at a time, every start after the sweep), `make-run.ts` (the preview's variables and its run), `run.ts` (the steps, readiness through `/api/health`, stop through the preview's own `/api/shutdown`, then the process-family rule of the shared engine in `packages/providers/src/harden/dev-preview/`, then the built CLI's `stop --home` if a runner is left), `env.ts` (the allowlisted environments, the empty `ZDOTDIR` for install and build), `commit-facts.ts` (the commit's marker, its symbolic links, its migrations with their content hashes, its checkout: a clone without `--shared`, alternates repacked away, `core.symlinks=false`), `git-facts.ts` (head, base from the remote, the start's base checked with `merge-base --is-ancestor`, changed files), `confirm.ts` (the dialog on the screen: `osascript` with the texts as arguments, never as script), `plan.ts`, `eligibility.ts`, `compat.ts`, `copy-db.ts` (the worker and the disk check) and `copy-home.ts`, `home.ts`, `settings.ts`, `record.ts`, `verify.ts`, `leftovers.ts`, `docker-tag.ts`, `routes.ts` (`/api/harden/prod-preview`; start, link and the setting's change are this computer only). The steps are started by the shared engine with `SpawnSpec.argv`, a program and its arguments with no shell.
- **Inside the built preview:** `secrets.ts` (`hardenPreviewSecrets`, from `CODEDEN_HARDEN_PREVIEW_SECRETS`: `none` or `read:<default|home mark>`), `watchdog.ts` (`hardenPreviewWatchdog`, from `CODEDEN_HARDEN_PREVIEW_PARENT`), `docker-tag.ts` (from `CODEDEN_HARDEN_PREVIEW_ID`) and `instance.ts` (`hardenPreviewHolds`, from `CODEDEN_HARDEN_PREVIEW_ID` and `CODEDEN_HARDEN_PREVIEW_HOME`: a project is held unless it is listed in `<preview home>/harden-preview-projects.json`; an unreadable list holds every project). GitHub's poll loop skips a held project, and `holdsPmWakes` (`services/secure-foundation/quiet.ts`) keeps its PM from being woken or started. The list is written only by `PUT /api/harden/prod-preview/instance/projects/:id`, this computer only, inside a preview. `packages/providers/src/policy/harden-preview-guard.ts` reads `CODEDEN_HARDEN_PREVIEW_APP_HOME` from the runner's own environment: every verdict of the approval classifier is read a second time with that home as the session's home, and the more severe one is kept, so it can only add asks; without the variable nothing changes. The variables start with `CODEDEN_` so agent environments, which drop every such variable, never pass them on. A commit must carry `HARDEN_PROD_PREVIEW_MARKER` (protocol 4) in its copy of the contracts file, or the service refuses to build it.
- **Upstream call sites** (each in the drift guard): the route in `routes/api.ts`; the secret store, the watchdog and the stop on close in `server.ts`; the Docker image tag in `execution/docker/args.ts`; the held projects in `services/github/sync.ts`; the classifier's command entry and its re-exported file checks in `policy/risk.ts`, and the search helpers' import in `claude/tools.ts`; the client field in `lib/api/client.ts`, `http-client.ts` and `mock/index.ts`; the contracts export.
- **Why a copy keeps only some tables** (`KEPT_TABLES` in `copy-db.ts`): every other table is emptied, so a table upstream adds later is left out of a copy by default. The copy is trimmed by the installed app, which knows its own schema, before the preview migrates it. The worker's code is a plain string, so no bundler renames what it needs.
- **Choices against the original brief:** previews inside the app's home, in a folder of their own, so the approval guard covers them; one commit built in a folder of its own, not the worktree as it is; projects cloned instead of pointed at your checkout; "Allow and start" instead of "Save and allow" (nothing is saved); the stores checked after the start as well as before; the credentials option off behind a setting; no change to the Vercel driver.
- **Tests:** `apps/server/test/harden-prod-preview-*.test.ts` (scripted processes, git and `fetch`; real SQLite, a real worker thread and real git repositories in temp folders; no real builds), `packages/providers/test/harden-preview-guard.test.ts` (the classifier inside and outside a preview), `packages/providers/test/harden-preview-argv.test.ts` (steps with no shell, against a home folder of the test's own), and `apps/web/test/prod-preview.test.tsx`. A change to the guard is compared with the base branch's classifier over the test strings and generated variants of them, in POSIX, Windows, PowerShell and Git Bash contexts: identical outside a preview, never looser inside one.
