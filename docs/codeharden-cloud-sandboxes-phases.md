# Cloud sandbox runners: phased plan

> Status: **in progress**. **Built: C1, C2, C3, C4, C5, the review fixes of C1–C4** ("Review fixes" below), **C6, the 5-minute stops, C7, the second review's fixes and C8** ("Review fixes 2"). The phases of [codeharden-cloud-sandboxes.md](codeharden-cloud-sandboxes.md) (the design; section numbers below are its own), written as issue drafts. The owner asked for the whole feature to be reviewed working in one place, so the phases are built in order on one integration branch, `feature/cloud-sandboxes`, with one pull request into `harden` that stays a draft until the owner's review; each phase is its own commits there, well under 5,000 changed lines. C1–C5 need no account and no owner decision; everything testable runs in `pnpm test` with the Fake provider and the scripted fake driver, no network and no real timers.

Every phase also: adds its `CALL_SITES` entries in `scripts/harden/upstream-drift.test.mjs` for each upstream file it touches; adds a changelog fragment (`changes/<issue>-<slug>.md`) when users see it; keeps tokens and keys out of logs, events and the journal with a test that greps them; updates the design's status line and adds "Built in" notes to it.

## C1. The neutral layer and a scripted cloud backend

**Title:** `feat(server): provider-neutral cloud sandbox layer with a scripted fake backend`

**Why.** Every later phase needs the contracts, the driver interface and a backend that runs without an account.

**Scope.**
- Contracts (§3): `HARDEN_SANDBOX_BACKEND_IDS`, `CloudCapabilities`, `CloudBackendStatus`, `CloudSandboxSummary`, `CloudSandboxSpec`, `HardenSandboxRef`; round-trip tests.
- Call sites: the fork ids spread into `ProjectExecutionBackend` and `RunnerBackendId`; `SandboxRef` as a union; `services/container.ts` wraps `SandboxService` with `hardenSandboxes(...)` (built in `server.ts`, see below).
- `apps/server/src/harden/sandboxes/`: `CloudSandboxDriver`, `CloudExecutionBackend`, the registry, the wrapper (placement, reattach, release with upstream's unpushed-work check, `recordFor`), and `drivers/fake.ts` (in-process runner, its own home, capabilities set by tests), loaded only with the Fake provider.
- The runner accepts `--backend` values from the widened enum.

**Out of scope.** UI, settings file, lifecycle timers, real providers, credentials.

**Acceptance criteria.**
- [x] A project set to the fake backend starts a Fake session in a fake sandbox: clone from a local bare repo, a turn, files, a checkpoint diff, an MCP call, `create_pull_request` to a test remote, all through the link.
- [x] Server restart: the session re-links to the same fake sandbox and resumes by `seq`.
- [x] Archive keeps a sandbox with unpushed work and removes a clean one (upstream's outcomes and messages).
- [x] Local and Docker sessions behave exactly as before (upstream's suites pass unchanged).
- [x] Nothing branches on a backend id where a capability exists (a test lists the fork's `=== "vercel-sandbox"` comparisons: none outside drivers).

**Size.** About 1,800–2,500 lines. **Depends on:** the design. **Needs the owner:** nothing.

**Built in C1** (#64, PR #65; about 2,000 lines). All five criteria met. Where it differs from the scope above:
- The wrapper is `HardenSandboxService extends SandboxService`, built by `hardenSandboxes(...)` in `server.ts`, not in `services/container.ts` (design §2).
- The fake backend has an id of its own, `fake-sandbox`, so the id list has three entries; only a backend with a registered driver is listed or selectable.
- `SandboxRef` is the union of `DockerSandboxRef` (upstream's, renamed in place) and `HardenSandboxRef`, which keeps upstream's `container` and `volume` field names.
- Release reuses upstream's `checkClone`, `keptOutcome` and `deletedMessage` instead of a fork copy, so its messages say "container", as upstream's do.
- Two upstream contract tests that pin the enums' `.options` exactly now name the fork's ids (each a `CALL_SITES` entry); every other upstream suite is unmodified.
- The id scan covers all of `apps/server/src/harden/**` outside `drivers/` and asserts it finds the fake driver's own id, so it can't pass vacuously.

## C2. Settings › Sandboxes

**Title:** `feat: Settings › Sandboxes page for Docker and cloud backends`

**Why.** The owner wants all configuration in one page.

**Scope.**
- `<home>/harden-sandboxes.json` (`CloudBackendSettings`: on/off, region, size, run cap, concurrency cap, idle timeout, network mode (restricted or open) and extra hosts, default backend, snapshot ids), read and written only by the server; per-project overrides for the network mode and install scripts. Extra hosts are validated as plain hostnames, at most 64; a backend whose capability is `networkPolicy: "none"` shows "Not available".
- Keychain keys for backend credentials (`SecretKey` widened by a fork list); set, replace and remove; values never returned.
- Routes `/api/harden/sandboxes/{settings,status,test,sandboxes,sandboxes/:name/{stop,delete}}`; credentials, on/off and public URLs only from this computer.
- The page (lazy) with Docker (upstream's detect, its fixed limits shown) and the fake backend; the live sandboxes table with Open, Stop and Delete… (Delete uses the archive rule).
- One `CALL_SITES` line in `settings.tsx`.

**Out of scope.** The picker; lifecycle enforcement (fields are stored and shown; C4 enforces them); real providers.

**Acceptance criteria.**
- [x] Mock-client stories for each backend state (off, not set up, signed out, available, failed test) and an empty, a busy and an orphaned sandbox list.
- [x] A remote device sees the page but can't change credentials or turn a backend on (403), and can stop a sandbox.
- [x] A test reads the settings file, the settings API's responses and the logs after setting a credential: no value anywhere.
- [x] Delete of a sandbox with unpushed work offers "Delete anyway" with upstream's message.

**Size.** About 1,500–2,500 lines. **Depends on:** C1. **Needs the owner:** nothing.

**Built in C2** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-sandboxes-settings.test.ts`, `apps/server/test/harden-sandboxes-settings.test.ts` and `-live.test.ts`, `apps/web/test/harden-sandboxes.test.tsx` (the stories). Where it differs from the scope above:
- **More is this computer only.** Besides credentials and turning a backend on, opening a backend's or a project's network, adding a host to the list and turning a project's install scripts on are refused to another device (`apps/server/src/harden/sandboxes/access.ts`); another device can make each of them stricter and change everything else (region, size, caps, idle stop, the default place). Public preview URLs aren't on the page yet: C9 adds the switch.
- **Upstream's `/api/secrets` refuses the fork's keys.** `SecretKey` spreads `HARDEN_SANDBOX_SECRET_KEYS`, so without a guard upstream's generic routes (which any signed-in device may call) could set them. Two lines in `routes/system.ts` refuse and hide them; only `/api/harden/sandboxes/settings/credentials/:key` sets and removes them. So far the list has only the fake backend's test token; C7 adds `harden.vercel.*`.
- **No `untested` state.** A backend that is on and set up is checked once before its state is first shown; the result and its time are kept in memory (`readiness.ts`) until a test, a credential or its settings change. `CloudBackendStatusCode` gains `turned_off`. An off or not-set-up backend is refused for new sessions without asking its provider.
- **The driver interface grew.** `label`, `description`, `credentials` (the fields the page shows), `defaultEnabled` (off for anything that bills an account), and a `CloudDriverEnv` given at construction (`secret(key)`, the only way a value is read). The fake driver is on by default, and a test can make it require a token (`fakeSandboxCloud.acceptToken`) to reach "not set up" and "signed out".
- **Region and size already apply** to new sandboxes (`CloudExecutionBackend.placement`); the run cap, concurrency and idle stop are stored and shown only (C4).
- **Per-project overrides are on the Sandboxes page** ("Per project"), not the project page, so no upstream call site in `project.tsx`.
- **Delete of a sandbox no session can speak for** (no runner record, or its session is gone) is kept unless forced, with upstream's `keptOutcome` / `deletedMessage` wording; one whose session is archived goes through upstream's release as archive does. Stop and Delete only act on a name the backend itself lists as this install's.
- **Stop doesn't wake.** After Stop the hub's client keeps retrying the link; the next session start or a server restart resumes it. Waking on send is C4.
- **Call sites:** `settings.tsx` (one entry), `routes/api.ts`, `routes/system.ts`, `contracts/src/api.ts`, `server.ts` (`hardenSecrets`), and the web client (`client.ts`, `http-client.ts`, `mock/index.ts`), each a `CALL_SITES` entry.

## C3. The "Runs on" picker

**Title:** `feat(web): choose where a session runs from the composer`

**Why.** The owner's dropdown at the bottom of the chat.

**Scope.**
- `GET /api/harden/sandboxes/placements?projectId=` (`HardenPlacement[]` with reasons and an hourly estimate); `hardenPlacement` on the new-session request, validated by the wrapper.
- `runs-on-picker.tsx` in the composer footer (one line in `session-options.tsx`): new-session draft, running session (shows where, time left, cost so far; switching sets the project default for next sessions, §8.2 option A), orchestrator and PM chats (locked, with the reason).
- The session header chip (backend, region, run time left).
- The notice about personal agent settings not coming along.

**Out of scope.** The handoff (C10), lifecycle (C4).

**Acceptance criteria.**
- [x] Choosing the fake backend for one session of a `local` project runs that session there; the next session runs locally.
- [x] Every unavailable reason in §8.1 renders, disabled, with its fix link (mock stories).
- [x] Orchestrator and PM chats can't choose another place; the API refuses one too.
- [x] Mobile layout: the picker fits the composer on a phone-width viewport (story).

**Size.** About 1,200–2,000 lines. **Depends on:** C2. **Needs the owner:** nothing.

**Built in C3** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-sandboxes-placement.test.ts`, `apps/server/test/harden-sandboxes-placement.test.ts`, `apps/web/test/harden-runs-on.test.tsx` (the stories). Where it differs from the scope above:
- **Contracts.** `harden-sandboxes-placement.ts` (`HardenPlacement` with `where`, `code`, `reason`, `fix` and `fixPage` for the link, region, size, capabilities, network and `hourlyUsd`; `HardenPlacements`; `HardenSessionPlace`; the per-session file) and `harden-sandboxes-start.ts`, which holds `hardenPlacement` alone so `api.ts` and the page's API never import each other. `HardenPlacementCode` adds `needs_credentials`, `role_locked` and `cap_reached` to the backends' codes. The lock reason and the "personal settings don't come along" notice are constants there, shared by the server and the web.
- **Routes.** `GET /api/harden/sandboxes/placements?projectId=&provider=&role=` and `GET /api/harden/sandboxes/sessions/:id` (the session's place, the places for the project's next sessions, and the page's default); both read-only for any signed-in device (`placement-routes.ts`). A start's place is not set through a fork route: it is `hardenPlacement` on upstream's `POST /api/sessions`.
- **The server never trusts the choice.** `SessionService.start` calls `hardenStartPlacement` (three lines in `session-service.ts`), before upstream's duplicate-work check, so that check and the session's creation stay one step with no wait between them (a test starts the same work twice at once): anything but this computer is refused for the orchestrator and PMs (`placement_locked`), and another place must be one this server has and can use now for the project, by the readiness gate and last check, upstream's Docker detect and the GitHub rule (`backend_unavailable` with the reason and fix). The session is then built for the project as it would see it, so upstream's `assertStartable` checks the provider's sign-in for that place.
- **Where the choice is kept.** `<home>/harden-session-placements.json` (session id → place, mode 0600, `session-placements.ts`); the wrapper's `effective(session, project)` puts it in place of the project's backend in `wants` and `place`, so upstream's launcher, a retried start after a failure, a queued start and a restart all use it. Entries of deleted sessions are dropped at the next reattach. C4's `<home>/harden-sandboxes.db` can take this over.
- **Every cloud backend the server drives is listed**, including one that is off (disabled, "turned off", with its fix), as the design's sketch shows; the brief's "each enabled cloud backend" would have hidden the reasons the criteria ask to render.
- **The default** is the project's backend when it isn't this computer, else the Sandboxes page's default; the draft sends the place it shows, so an untouched draft starts where the picker says. Factory and automation sessions (no picker) keep following the project's backend.
- **A running session's switch** (§8.2 A) sets the project's `execution.backend` through upstream's `PATCH /api/projects/:id` (which checks the place is usable), after a confirmation that says the session stays where it is and that factory and automation sessions follow. Choosing "This computer" while the page's default is elsewhere says so: such a project starts new sessions at the page's default.
- **Not yet from the server:** `cap_reached` (C4 counts running sandboxes and queues starts; the web renders it, selectable, in a story), an hourly figure for a real backend (the driver's optional `hourlyEstimateUsd`; C4's price table fills it), and a fix link for `needs_credentials` (C6 adds provider sign-in to the Sandboxes page; until then the reason has no link).
- **The header chip** shows backend, region and the time left in the run (from the driver's `runExpiresAt`; the fake driver reports one when a test gives it `maxRunMs`), with the sandbox name, size and cost in its tooltip. Like upstream's cost chip it is hidden when the header is narrow; the composer's picker shows the same there.
- **Fixes to C2 from the review of PR #67:** the page's saves go out one at a time and an earlier answer never undoes a newer change (`use-sandboxes.ts`); an archived project's overrides are kept when the page saves (`page-settings.ts`); Delete of a sandbox whose session isn't archived goes through upstream's archive, which stops the session before its clone is checked (`page-live.ts`).
- **Call sites:** `contracts/src/api.ts`, `contracts/src/index.ts`, `services/sessions/session-service.ts` (three lines), `composer/draft-options.tsx`, `composer/session-options.tsx`, `thread/thread-header.tsx`, `lib/new-session.ts` (the request) and `project/use-start-draft.ts` (the draft forgets its place once started), each a `CALL_SITES` entry.

## C4. Lifecycle, live stats and the compute ledger

**Title:** `feat(server): idle stop, wake, caps, sweep, run caps and compute cost for cloud sandboxes`

**Why.** Cloud sandboxes cost money while they run and stop at the provider's caps.

**Scope.**
- Idle stop, wake on send or open, run-cap extension and rollover (§5.3), per-backend caps with queued starts, the orphan sweep (§10.1), all on an injected clock.
- `harden.stats` runner command (cgroup and `/proc`: CPU, memory, disk), polled only while someone looks; a fork file in `apps/runner/src/harden/` registered by one call site.
- `<home>/harden-sandboxes.db` with `ComputeUsageEntry` rows; `HARDEN_SANDBOX_PRICES` (dated, with sources); the Usage page's Compute column; budgets and factory limits add compute (one call site each); per-backend monthly spending caps (default $20, design §14 question 3): at the cap no new sandbox starts and idle ones stop; a per-session hourly cost warning.
- The session timeline notes stops, wakes and rollovers.

**Out of scope.** Docker lifecycle (upstream's Phase 7); real providers.

**Acceptance criteria.**
- [x] With the fake driver and the test clock: idle → stop after N minutes; a message wakes it and the session resumes; a run cap rolls over after the turn; a turn running at the cap is resumed with "you were interrupted".
- [x] The cap queues the start over it and starts it when one stops (tested with a cap of 1: the second start).
- [x] The sweep stops only this install's labelled sandboxes without a live session and never deletes one.
- [x] Ledger rows for a finished run equal the scripted usage × the price table; reports show them as estimated; a budget alert fires on compute alone.
- [x] Runs at 23:50 and 00:05 (`CODEDEN_TEST_CLOCK`) book usage to the right day.
- [x] At the monthly cap: a new start on that backend is refused with the reason, an idle sandbox is stopped, a running turn finishes; another device can't raise the cap.
- [x] The ledger database is made on first use and survives a restart; a corrupt or missing file never stops the server, and sandboxes are refused with the reason until it reads (nothing counted as zero).

**Size.** About 2,000–3,000 lines. **Depends on:** C3. **Needs the owner:** nothing (question 3 decided: a $20 monthly cap per backend, enforced in this phase).

**Built in C4** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-sandboxes-usage.test.ts`; `apps/runner/test/harden-stats.test.ts`; `apps/server/test/harden-sandboxes-lifecycle.test.ts` (idle stop and wake, live figures, the run cap, the concurrency cap, the sweep), `-spend.test.ts` (the ledger's rows and reports, budgets, the hourly warning, the spending cap, an unreadable or missing ledger) and `-ledger.test.ts` (the file, the day split, the caps' states, the slots; it is in the root config's `CLOCK_SAMPLE`, so it also runs at 23:50 and 00:05); `apps/web/test/harden-sandboxes-cost.test.tsx` (the stories). Where it differs from the scope above:
- **The lifecycle** is `apps/server/src/harden/sandboxes/lifecycle.ts` (with `lifecycle-usage.ts` for booking and `sweep.ts`), started from `server.ts` (`startHardenSandboxLifecycle` in `hooks.ts`): a tick every minute and the sweep after reattach and hourly, both unref'd timers, both skipped when a test drives them (`lifecycle.manual`); its clock is `lifecycle.now`, and the scripted provider's is `fakeSandboxCloud.now`. Activity is a turn (`starting`, `running`, `waiting`), a browser viewer (`BrowserBridge.viewerCount`), a terminal or running session in the sandbox's runner (`runner.status`), and C5's dev preview through the `previewRunning` hook, unset so far.
- **A stop drops the link**: the hub's client is removed, so nothing retries a stopped sandbox, and the sandbox is marked in the ledger's file (`sandbox_marks`) so a server restart doesn't resume it (reattach skips it); the next message (`session-service.ts`), a new terminal (`realtime/terminals.ts`) or the files panel (`routes/session-files.ts`) wakes it through `hardenWake`, which resumes it, starts its runner and links again; the session then resumes through upstream's provider-resume path. A wake is refused with the reason at the spending cap or when the concurrency cap is full. Settings › Sandboxes' Stop goes through the same stop for cloud sandboxes (Docker's is upstream's, unchanged). Delete of a stopped sandbox links to it first, so upstream's clone check can run.
- **Run caps.** The cap is the smaller of the backend's `maxRunMs` and the page's run cap. While a session is active and the backend has `extendRun`, a run within ten minutes of its provider's expiry is extended by up to an hour, never past the cap; otherwise, from ten minutes before the cap, the run is rolled over (stop, resume, link) at the first tick with no turn going. A sandbox its provider stopped while a turn ran is resumed at once, and upstream's recovery continues the turn with its "You were interrupted by a CodeDen restart" message (the existing path's own words); one stopped between turns stays stopped until the next message.
- **Concurrency.** `capacity.ts` counts what the backend lists as running plus slots held for starts and wakes in progress, synchronously, so two starts can't take the last slot. A start past the cap is created `queued` (one changed line in `SessionService.start`: `|| placed.queued`, `behind: []`), and upstream's queue starts it when a slot frees (`hardenMayStart` in `SessionLifecycle.drainQueue`; the lifecycle runs the queue after it stops a sandbox). The picker shows `cap_reached` from the server; `place()` refuses a start that somehow comes past the cap.
- **The sweep** reads the new install label (`codeharden.install`, this install's `<home>/install-id`, as Docker's): the fake driver lists no sandbox labelled for another install. It skips sandboxes made in the last ten minutes and starts holding a slot (their runner record may not exist yet), stops only, and leaves listing for deletion to the page's existing orphan rows.
- **`harden.stats`** is `apps/runner/src/harden/stats.ts`, registered by one `case` in `apps/runner/src/commands.ts` and spread into upstream's `RunnerCommand` union and results (`HardenRunnerCommands`, two lines in `contracts/src/runner/commands.ts`). The server never polls it: `GET /api/harden/sandboxes/sessions/:id/stats` asks the runner when the page asks, and the page asks every 15 s only for running sandbox rows on screen. A stopped sandbox is never woken for it.
- **The compute ledger** is `<home>/harden-sandboxes.db` (`ledger-db.ts`, `node:sqlite` directly, a `meta` table with its schema version; nothing under `apps/server/drizzle/` changed), mode 0600. A run is booked once finished (the driver's new optional `runs()`; the fake driver reports scripted usage per run, `fakeSandboxCloud.runUsage`) and as a live estimate while it goes (`estimated-live`: memory only, unless the provider reports CPU live), each run split at local midnight in the usage settings' timezone, so a day's budget counts that day's share. `<home>/harden-sandboxes-ledger.json` records that a ledger was made: a ledger file gone after that is `missing`, never a fresh zero. A file that can't be read, or is missing, is reported (`GET …/status`, the Usage page), refuses every new sandbox and every wake on every cloud backend, and is tried again on each use; "Start a new ledger" (this computer only, `POST …/ledger/start-over`) renames the old file aside and starts empty. Upstream has no database backup to add it to, so it isn't in one.
- **Prices** are `HARDEN_SANDBOX_PRICES` in `packages/contracts/src/harden-sandboxes-usage.ts`: a scripted row for the fake backend, and Vercel's Pro rates for `iad1` read on 2026-11-28 from its pricing page (updated 2026-09-10): active CPU $0.128 an hour, memory $0.0212 a GB-hour, transfer included in Pro, creations $0.60 a million, snapshots $0.08 a GB-month. Other regions' rates differ; C7 checks them against the account. The picker's hourly figure is every vCPU busy for an hour plus memory, from that table unless the driver gives its own (`hourlyEstimateUsd`). A backend with no price and no reported dollars can't start sandboxes (its spending can't be told).
- **The spending cap** (`spend.ts`) is `monthlyCapUsd` per backend (default $20; null for none) and `hourlyWarnUsd` (default $0.50 an hour, an assumption: the design names a warning but no figure), both new `CloudBackendSettings` fields with defaults, so a settings file from C2/C3 still reads. From 80% the page shows a warning; at the cap a start is refused (409 `spending_cap`, the picker's new `spending_cap` code, disabled, with a link to the page), idle sandboxes stop at the next tick, a running turn finishes and its sandbox stops once idle, and a stopped one isn't woken. The month is the usage settings' timezone's. Raising a cap or the warning, or clearing either, is this computer only (`access.ts`); lowering is open to any device. The hourly warning is a timeline note once per run, when its estimated cost per hour so far (after ten minutes) reaches the figure.
- **Budgets and factory limits** add compute through one call each in `usage-service.ts` (`budgetStatuses` and `spendSince`, which the factory's limits read), via `hardenComputeUsd(db, …)`, which finds the server's ledger by its database. A ledger that can't be read adds nothing there; while it can't, no new paid sandbox starts.
- **The Usage page's Compute column** is a section of its own on the reports page (`compute-section.tsx`, one call site in `routes/reports/index.tsx`): total, then a table per session, project or who started the work, with runs, run time and the compute cost, "≈" (estimated) and "live" while a run is going; hidden when no sandbox ran in the range. Upstream's top-sessions table is unchanged.
- **The live list** shows each sandbox's age, run time left, usage (run time and CPU from the ledger), estimated cost from the ledger, why the lifecycle stopped it, and live figures while it runs.
- **The timeline notes** are notice items with code `harden_sandbox` (`notes.ts`), in the session's latest turn: idle stop, spending-cap stop, wake, rollover, a turn cut off at the cap, a stop from the page, the hourly warning. upstream's notice card shows them.
- **The per-session placement file** stays `<home>/harden-session-placements.json`: moving it into the database would make every start depend on the ledger being readable, which the spending gate alone should decide.
- **Call sites:** `contracts/src/index.ts`, `contracts/src/runner/commands.ts` (two lines), `runner/src/commands.ts`, `server.ts` (start and stop), `session-service.ts` (the queue line and the wake), `sessions/lifecycle.ts`, `realtime/terminals.ts`, `routes/session-files.ts`, `usage/usage-service.ts` (two), `web/src/routes/reports/index.tsx`, each a `CALL_SITES` entry; plus `harden-sandboxes-ledger.test.ts` in the root `vitest.config.ts`'s `CLOCK_SAMPLE`.

**What C5 and C6 should know.** C5: set `previewRunning` in `startHardenSandboxLifecycle` so a running preview counts as activity; a preview's port dies with a stop or a rollover, so the Dev Servers page should show it stopped then; `hardenWake` is the way to bring a stopped sandbox back before starting one. C6: a wake re-links with a new hub client, so credentials must be re-sent on every `client.start()` (the criterion "a new link after a restart re-sends credentials" covers wakes and rollovers too); `CloudSandboxes.relink` is the one place a link is made again.

## C5. Dev preview in sandboxes

**Title:** `feat: dev previews for sessions that run in a sandbox`

**Why.** Today a session without a local worktree can't have a dev preview (upstream's eligibility rule), so Docker and cloud sessions lose it.

**Scope.**
- Runner commands `harden.preview.start/stop/status` (a fork file), started only through `starter.ts` with the command from `<home>/dev-preview.json`; the same process-family rules as `process-table.ts`.
- The browser panel opens it on the sandbox's `localhost`; the Dev Servers page lists it with its backend; stop is the owning switch's off path.
- Idle detection counts a running preview as activity.

**Out of scope.** Public URLs (C9).

**Acceptance criteria.**
- [x] With the fake backend, a confirmed project's preview starts in the sandbox, shows in the panel and on the Dev Servers page, and stops from both.
- [x] No command is ever read from the repository or accepted from a request or a tool (the existing dev-preview tests extended to the runner path).
- [x] Works for Docker sessions too.
- [x] (Added with the brief) An untrusted sandbox runner can't make the server believe in a preview for a session not routed to it, nor open anything outside that session's sandbox.
- [x] (Added with the brief) A preview keeps an otherwise idle sandbox awake; stopping it lets idle stop happen; a rollover ends it and the page shows it stopped.

**Size.** About 1,200–2,000 lines. **Depends on:** C1 (C4 for idle). **Needs the owner:** nothing.

**Built in C5** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-preview.test.ts`; `packages/providers/test/harden-process-table.test.ts`; `apps/runner/test/harden-preview.test.ts` (the runner's commands, scripted processes); `apps/server/test/harden-preview-sandbox.test.ts` (the server's side over a scripted, untrusted runner: commands only from the store, crafted answers, links, wake refusals, the limits), `-cloud.test.ts` (the scripted cloud backend with a real in-process runner: start, panel link, Dev Servers, both stops, an agent tool, a frame sent to the runner by something in the sandbox, idle, a page stop, a rollover) and `-docker.test.ts` (the scripted Docker backend); `apps/web/test/harden-preview-sandbox.test.tsx` (strip, dialog wording, link, Dev Servers row). The existing dev preview suites pass unchanged. Where it differs from the scope above:
- **One engine.** The dev preview's process-family rule (`familyOf`), its spawn, the `Preview` state machine (prepare, start, one restart, timeouts, the link from the output) and the prepared-folder record moved from `apps/server/src/services/dev-preview/` into `packages/providers/src/harden/dev-preview/`; the server's files re-export them, and the runner's `apps/runner/src/harden/preview.ts` runs the same `Preview` in the session's clone. So "the same process-family rules as `process-table.ts`" is the same code, not a copy. Where `ps` is missing (slim images) the process table is read from Linux's `/proc`.
- **The refusal was the fork's.** "This session runs in a sandbox" came from the fork's own `eligibility.ts`, not from upstream, so it was replaced there (`inSandbox`); no upstream call site was needed for it.
- **The server's mirror.** `SandboxPreview` (`services/dev-preview/sandbox-preview.ts`) implements the handle the service, the starter, the limits and the Dev Servers page use (`PreviewHandle` in `preview.ts`). It starts only from the starter, with the settings the starter read; each start has a random run id, and only answers about that run from the runner the session is routed to (`runners.forSession`) are used. The link is rebuilt from `localPreviewUrl` (loopback only), on the run's first port (or, for a link from the output, a port that isn't one of the app's), with the host `localhost`. The runner's messages and log lines are one plain bounded line / stripped text.
- **Where a session runs** is decided by `harden/sandboxes/preview-port.ts`: its runner record is a sandbox this server made (Docker or a cloud backend, a sandbox name, no home, the session's own record), never what a runner reports. The label is the one the session header uses ("Docker", the driver's label).
- **The runner picks the ports** in the sandbox, from the same range, avoiding the app's reserved ports and its own; the server checks the count, the range and the reserved ones. Sandbox previews don't count against this computer's limits and are never evicted for room (`room.ts`, `starter.ts`).
- **Lease.** A run the runner hears nothing about for two minutes ends there (a stop the link couldn't carry, the app quitting); the runner's close ends them all (one call site in `runner.ts`). A runner that no longer knows the run, or can't be reached for a minute, ends the server's mirror with the reason.
- **Lifecycle.** `previewRunning` and a new `previewEnded` are set in `startHardenSandboxLifecycle`; `stop` and the rollover end the preview with `PREVIEW_STOPPED` / `PREVIEW_ROLLED_OVER`. At the spending cap a preview alone no longer counts as activity (the lifecycle's `activity` tells work from a preview), so a preview can't keep a sandbox paying past its cap. A start wakes a stopped sandbox first through `hardenWake`; a refusal reaches the person and nothing is sent.
- **The panel.** `POST /api/dev-preview/sessions/:id/open` opens the address the service built in the session's browser (the runner's Chromium, never native views, which would show this computer's `localhost`). Any signed-in device may use it: it opens nothing on this computer.
- **The dialog.** `DevPreviewConfirmDialog` takes the session's `sandbox`; from such a session's switch it asks "Run these commands in this session's sandbox?". A confirmation from either question covers the same stored commands (`docs/dev-preview.md`, "In a sandbox").
- **Contracts.** `harden-preview.ts` (`harden.preview.start/status/stop`, spread into upstream's runner commands through the fork's existing `HardenRunnerCommands` list, so no new upstream line there) and `DevPreviewState.sandbox` (optional: absent means this computer).
- **Call sites:** `contracts/src/index.ts`, `providers/src/index.ts`, `runner/src/commands.ts` (three `case` lines), `runner/src/runner.ts` (the close), `runner/src/index.ts` (the test seam), `web/src/lib/api/mock/index.ts`, each a `CALL_SITES` entry; the `process.ts` entry now points at the shared engine.

**What C6 should know.** A sandbox preview's environment is the sandbox runner's own (`agentEnv` over its `process.env`): once C6 puts provider credentials into runner memory, keep them out of `process.env`, or the preview's processes (the repository's code) inherit them; a test that greps a preview's spawn env for the credential would pin it. Install scripts (§9.6): the preview's prepare command runs `npm ci`/`pnpm install` through the runner, so the user-level "no install scripts" settings C6 writes apply to it too; say so on the switch. The push rule is unaffected: a preview starts no git operation.

## Review fixes (after C5, before C6)

An independent review of C1–C4 found no blockers, five important findings about money and the lifecycle, and twelve minor ones. Each is fixed on `feature/cloud-sandboxes` with a regression test; C5's code was checked against each. What changed in behaviour:

- **No new paid work at the spending cap** (I1). A message to a session on a backend at its cap (or whose spending can't be counted) is refused with the cap's reason (409 `spending_cap`), even while its sandbox runs; so is a dev preview's start. A message queued before the cap stays queued rather than starting a turn. A turn already running finishes. `hardenWake(…, "turn")` in `SessionService.send`, `hardenTurnHeld` in `flushOutbox`. Test: `apps/server/test/harden-sandboxes-review-cap.test.ts`.
- **What keeps a paid sandbox running is the server's own state** (I2, `lifecycle-activity.ts`). At the cap only a turn the server sees running (`starting`, `running`, a message being delivered) keeps one going: a session waiting on a person, a viewer, a preview and a terminal no longer do, and a runner's own `runner.status` is never asked there. Below the cap, waiting on a person (an unanswered question or approval, or a terminal the runner reports open) lasts at most the new **`waitingStopMinutes`** (default 60, never less than the idle stop, on the Sandboxes page), counted from the last turn, message, keystroke (`hardenTerminalInput` in `terminals.ts`) or viewer. A stopped waiting session keeps its place; an answer wakes the sandbox (`hardenAnswerWake` in `SessionService.respond`), and since the request ended with the stop, recovery continues the turn and the agent asks again (the timeline says so). Tests: `-activity.test.ts`, `-review-cap.test.ts`, `-spend.test.ts` (inverted: a waiting session at the cap is stopped, its answer refused).
- **A stop and a message never overlap** (I3, M1). Each sandbox has one stop at a time (`LifecycleState.stopping`); a person's message, answer or keystroke bumps a counter that calls off a stop decided before it, and the session's status is read again just before the stop; a wake during a stop waits for it, then resumes. The mark is written before the provider is asked to stop (removed again if the stop fails). Test: `-review-race.test.ts`.
- **One gate for every resume** (I4, M2, M3). `CloudSandboxes.admit` (spending cap, ledger, concurrency) is passed by a start, a wake, the forced resume of a turn its provider cut off (refused at the cap: it stays stopped, marked `resume_held`, with the reason), a rollover, reattach and the wake that checks a clone before Delete (refused: kept with the reason; the clone check's own resume goes through it too). Reattach with an unreadable ledger resumes nothing stopped and notes why; reattach counts the running sandboxes it links against the concurrency cap. This makes the C4 note above ("refuses every new sandbox and every wake") true for every path. Tests: `-review-ledger.test.ts`, `-review-cap.test.ts`.
- **Every removal books the last run** (I5). Archive, Delete, a forced delete, a project's archive and a failed provisioning stop the sandbox, read its runs and book them before removing it (`UsageBooking.finish`); when the provider can't say, the runs are booked `usage-unknown` at their upper bound, never zero. The sweep's stop already booked. Test: `-review-ledger.test.ts`.
- **Unknown is never zero** (M4, M5). Prices are per region (`HardenSandboxPrice.regions`); a backend without a price row for its region can't start sandboxes unless it reports dollars itself (the reason names the region). Live runs carry `boundUsd`, their upper bound, which the cap counts (`ComputeLedger.capMonth`), and the page says "estimated, runs still going at most"; a run that can't even be bounded makes the month unknown. Budgets and reports keep the measured figure. Tests: `-ledger.test.ts`, contracts.
- **This install's sandboxes, in the generic layer** (M6). `CloudExecutionBackend.listOwn` keeps only sandboxes whose `installId` (new on `CloudSandboxSummary`) is this install's; the lifecycle, the sweep, the page and upstream's `list` read through it. `test/support/driver-contract.ts` is the contract each driver's test runs (`-driver-contract.test.ts` for the scripted one, with its `list` made careless).
- **Smaller ones.** M7: a start on the project's own cloud backend checks it can be used now, before anything is made (400 `backend_unavailable`). M8: `RunnerStats.reason` and `HardenSandboxStats.reason` are bounded (every other string a runner sends in the fork's schemas already was). M9: the design (§10.3) says what an older build does with the fork's backend ids and how to roll back. M10: a file's content, git, the diff, checkpoints and the browser panel of a stopped sandbox answer 409 `sandbox_stopped` with what to do (one `.use` in `routes/api.ts`), which the panels show as their message; they don't wake it (git status polls every 15 s). M11: "Start a new ledger" asks first and carries this month's spending (per backend and day, at the bound) when the old file still opens; the dialog and the toast say plainly when nothing could be carried and the caps count from $0. M12: another device may lower, not raise, concurrency, the run cap, the idle stop and the waiting stop. The upstream contract tests that spread the fork's ids are now backed by a fork test that pins the list (`packages/contracts/test/harden-sandboxes.test.ts`).
- **Call sites:** `session-service.ts` (the wake's mode, the answer, the queue), `realtime/terminals.ts` (open and typing), `routes/api.ts` (the stopped-panel guard), each a `CALL_SITES` entry.
- **Known limits.** A sandbox runner is still trusted for the server's own session status (a turn's events); a runner that never ends a turn keeps it "running" and so keeps its sandbox at the cap, bounded only by the run cap. Typing into a terminal whose sandbox was stopped reaches nothing (the terminal ended with the stop); opening a new one wakes it. An answer to a request that ended with a stop isn't replayed: the turn continues and the agent asks again.

**What C6 should know.** Every new link is made by `CloudSandboxes.relink` or `addRunner` (reattach); the wakes, the forced resume, the rollover and the clone check all reach `relink` after the gate, so credentials re-sent on every `client.start()` cover them. A wake now also comes from `SessionService.respond` (an answer) and a dev preview's start. The gate is `CloudSandboxes.admit`: anything C6 adds that resumes a sandbox must pass it.

## C6. Provider credentials, git rules and install scripts in sandboxes

**Title:** `feat: provider credentials, branch-only pushes and install-script control for sandboxed sessions`

**Why.** Without credentials only credential-free providers (the Fake) run in sandboxes (upstream's 4b); and once real agents run there, the push path and package installs need the rules of §9.5 and §9.6.

**Scope.**
- Keychain entries per provider for sandboxes (§9.2 table); the Sandboxes page's "Provider sign-in for sandboxes" with a test (a throwaway sandbox runs `<cli> --version` and its auth status, no model call; on the fake backend a scripted check).
- `harden.credentials` runner command (memory only, never journaled or logged), merged into each provider process's env by the runner.
- Claude's default per the owner's decision (design §9.2): the subscription token when one is stored, else an API key; the other choice always offered; the token's expiry reminder. A token is only ever one a person stored on the Sandboxes page: the app never looks for one in the server's environment and never captures one from a terminal (the person may make one with `claude setup-token` in a terminal they open from "Make one…", and paste it). See "Built in C6" below.
- The wrapper's availability rule per provider; Docker uses it too, replacing upstream's `credentialFree` refusal through the wrapper.
- The push rule (§9.5): a check in front of upstream's broker (one call site in `services/git-broker.ts`) that allows a sandbox runner's push only for the session's own branch, never the default branch or `main`/`master`, no force, tags, deletes or refspecs, to the literal GitHub URL, refused when the clone's git config has a `url.*` rewrite.
- The default branch's protection and whether a ruleset requires signed commits, read once per project and shown on the project and the Sandboxes page.
- Install scripts (§9.6): the runner's settings step before setup, the per-project switch, the setup failure hint.

**Out of scope.** File logins and the broker (upstream's `agent-execution.md`); proxy injection (C8); GitHub App tokens and signed commits (Later).

**Acceptance criteria.**
- [x] A test provider that reads its key from env starts in a fake sandbox only after a key is set; without one the picker shows the reason (with its link) and the server refuses the start.
- [x] The key is in no event, journal, log, settings file, command argument, sandbox env at creation, runner `process.env`, dev-preview, terminal or setup environment, or error message (test greps, with a distinctive fake value).
- [x] A new link after a restart, a wake and a rollover re-sends credentials before any session starts.
- [x] (Added with the brief) An untrusted sandbox runner can't ask for credentials, can't get another provider's or another session's, and a credential never goes to the home runner or a runner whose record isn't a sandbox of this install.
- [x] (Added with the brief) Removing a credential stops it being sent on the next link; the page says running sandboxes still hold it and offers "Stop sandboxes using it".
- [x] Push-rule table tests: the session's branch passes; the default branch, `MAIN`, a `+` refspec, a tag, a delete, another branch, two refspecs, another remote URL and a clone with an `insteadOf` rewrite are refused with a reason; home-runner pushes are unchanged.
- [x] An unprotected default branch shows the warning (scripted GitHub client); a ruleset requiring signatures shows its warning.
- [x] With install scripts off, a fixture package's `postinstall` doesn't run and `npm run` scripts do; the settings step run twice leaves each file with one line; the per-project switch and the person/factory default behave as stated.
- [x] (Added with the brief) Claude's default: a stored subscription token is used; with only an API key the key; with both the token unless the key was chosen; with neither, unavailable with the reason.

**Size.** About 2,000–2,800 lines. **Depends on:** C2. **Needs the owner:** nothing more (question 1 decided 2026-11-28).

**Built in C6** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-sandboxes-sign-in.test.ts`; `apps/runner/test/harden-sandbox.test.ts` (memory-only credentials, the install-script settings with a real offline `npm install` of a fixture and its control, the setup hint, `harden.git.inspect`); `apps/server/test/harden-sandbox-sign-in.test.ts` (the keyed Fake on the scripted backend: refusal and start, this computer only, delivery order and scope, removal and "Stop sandboxes using it", the greps, a wake, Docker, install scripts per session, the sign-in test), `-sign-in-relink.test.ts` (restart, rollover), `-sign-in-rules.test.ts` (Claude's default, who may be sent one, the install-scripts default, protection), `-push-rule.test.ts` (the table, and the rule in front of a real push); `apps/web/test/harden-sign-in.test.tsx` (the stories). Where it differs from the scope above:
- **No token is found or captured by the app** (the owner's brief for C6 overrides §9.2 steps 2–3): only one a person stored on the page is "available"; `claude setup-token` runs only in an ephemeral terminal the person opens from "Make one…", and they paste the token. The server never reads its own environment for a token, never runs `claude auth status` on this computer, and never reads a terminal.
- **The push rule is not in `git-broker.ts`.** The broker isn't told whether it serves a clone or a push, so the check is a hook on `RunnerClient.request` for `git.push` to a runner whose record is a sandbox (`runner-hooks.ts`, `push-guard.ts`, `push-rule.ts`), which also covers any future push path; `git-broker.ts` is unchanged. A non-sandbox, non-home runner (upstream's remote-runner tests) keeps upstream's push. The expected URL is the server's git broker's clone URL (the literal GitHub URL in the app; a test's broker gives its bare repository).
- **The push rule refuses more than listed**: a second `origin` URL, a mirror, `push.followTags`, submodule pushes, an HTTP proxy, a custom CA, certificate checks off, `core.hooksPath`, and a `pre-push` or `reference-transaction` hook (each would carry the push, or its credential, somewhere else). A rewrite in the user-level or system config is refused only when it applies to the project's URL, so a developer's own unrelated `insteadOf` doesn't block tests.
- **Delivery is a hook in upstream's `RunnerClient`** (`harden?.handshake`, awaited before `runner.configure`): sending after `client.start()` from the fork's code alone would race `onReady`'s recovery. Two call sites in `runner/client.ts`, one in `runner/hub.ts`.
- **The keyed Fake** (`packages/providers/src/harden/fake-keyed.ts`, provider `fake-keyed`) is loaded only by the scripted backend's runners (with the Fake provider) and listed on the page only then; it reads `FAKE_KEYED_API_KEY` from its session's options and answers with the key's fingerprint.
- **Docker follows the fork's rule only for providers the table knows**; any other keeps upstream's `credentialFree` rule. Upstream's `sandbox-placement.test.ts` case "the container's runner decides" now names a provider the table doesn't know (`unlisted-cli`): `claude` is decided at start (a `CALL_SITES` entry).
- **Install scripts** need the sandbox user's home, which only a runner started as a sandbox's has (`main.ts`, `hardenMainOptions`), and the fake driver gives its sandboxes a folder of their own; a runner on this computer never writes into the person's home.
- **Branch protection** is read in memory, once per project per server run ("Check again" reads again), not stored. "Protected" means classic protection or a ruleset with `pull_request` or `update`.
- **Call sites:** `contracts/src/index.ts`, `providers/src/index.ts`, `server/src/runner/client.ts` (the option and two calls), `server/src/runner/hub.ts`, `server/src/server.ts` (the test broker's clone URL), `runner/src/runner.ts`, `runner/src/commands.ts`, `runner/src/session-host.ts`, `runner/src/main.ts`, `web/src/components/project/project-execution.tsx` (upstream's "only providers that need no sign-in" line replaced, and the protection), `server/test/sandbox-placement.test.ts`, each a `CALL_SITES` entry.

**What C7 should know.** A Vercel sandbox's runner must be started with `--backend vercel-sandbox` through `main.ts` so it gets the sandbox user's home (`hardenMainOptions`). `driver.list()` must label each sandbox with its session id and install id: credential delivery reads it (`CredentialDelivery.target`), and a sandbox it doesn't list for that session gets nothing. The sign-in test makes a throwaway sandbox through `provision`, so the real driver bills a short run for it (it passes `admit`). The restricted network policy must allow each enabled provider's API host (the table's providers) and GitHub; `harden.signIn.check` runs the CLI's own status commands there. C8's injection would replace `harden.credentials` for API keys with placeholders; the subscription token stays over the link.

## Five-minute stops (after C6, the owner's rule of 2026-11-28)

The owner: "any sandbox that is waiting for anything more than a few mins should stop and save cost and resume when needed." Built on `feature/cloud-sandboxes` before C7:
- **Defaults** `idleStopMinutes` and `waitingStopMinutes` are both 5 (`HARDEN_DEFAULT_IDLE_STOP_MINUTES`, `HARDEN_DEFAULT_WAITING_STOP_MINUTES`); both stay settings on the page, raising them is this computer only. A settings file that already stored other values keeps them. A turn the server sees running is never stopped for either; a viewer and a running dev preview still count as work, as before.
- **The stop says so.** Idle and waiting stops say "stopped to save cost" in the timeline, and the session's open approvals and questions in the inbox get a line: answering wakes it (`lifecycle-requests.ts`).
- **A question answered meanwhile** (`SandboxWaker.answer`): the answer is recorded on the question item (its inbox item resolves), the gate is passed first (a refusal records nothing), and the cut-off turn continues with `carriedContinueMessage` instead of upstream's restart message, through one call site in `recovery.ts` (`hardenContinueMessage`). A deferred `ask_user` question whose turn already ended goes upstream's way: its answer is a message, and the message wakes the sandbox (before, the answer was dropped).
- **An approval answered meanwhile** wakes the sandbox and isn't applied: recovery ends the old request undecided, and the agent asks again.
- Tests: `apps/server/test/harden-sandboxes-wait-stop.test.ts` (the defaults, a running turn untouched, an approval asked again, a question's carried answer, a deferred question's answer as a message, a refused answer recording nothing). Call sites: `session-service.ts` (the request and who answered go to the hook), `recovery.ts` (the message).

## C7. The Vercel Sandbox backend

**Title:** `feat: Vercel Sandbox execution backend`

**Why.** The owner's first cloud provider.

**Scope.**
- `drivers/vercel/` over `@vercel/sandbox` 5.x, installed on demand into `<home>/deps` and pinned.
- Test connection; the snapshot preparation (§5.4: digest-keyed, one kept per region, refreshed expiry, `safe.directory`) with progress; create, resume, stop, remove (with snapshots), list by tag; the link (§4: batched `writeStdin`, `logs()`, kill-before-relink); `extendTimeout` and rollover; usage after each run into the ledger; region and size settings.
- The restricted network policy by default (§9.3), applied at create, with extra hosts and the per-project "Open internet"; the agent's one-line notice.
- Capabilities from §5.1; the price table's Vercel rows.
- `apps/server/scripts/harden-vercel-check.ts`, the manual check (§13), which also checks that an unlisted host is refused.

**Out of scope.** Injection (C8), public URLs (C9).

**Acceptance criteria.**
- [x] Unit tests against a fake SDK client: create, link, a dropped link re-opened (old command killed), stdin batching and resend by offset, stop and resume (runner restarted, session resumed), a run cap, remove with snapshots, the sweep, a 429.
- [x] The token is in no argument, env, snapshot file list, log or event (tests over the fake client's recorded calls).
- [x] The manual check ran in the owner's Vercel team (an agent, with the owner's CLI sign-in, under the owner's limits); its results (round trip, live `logs()`, plan detection, image choice, the wake time) are recorded in the design (§13).

**Built in C7** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-sandboxes-network.test.ts`; `apps/runner/test/harden-sandbox.test.ts` (`harden.network`); `apps/server/test/harden-vercel-driver.test.ts` (the driver over a scripted SDK, `test/support/fake-vercel.ts`: the driver contract, test connection and the plan, create's parameters and policies, a 429, the runner snapshot made once per recipe and region and again near expiry, the link's batching, a dropped link killed before the next (also after a restart), a failed write, no resume by itself, stop and resume and the runs' usage, extension, removal with snapshots, the token greps) and `-session.test.ts` (a Fake session through the server: the snapshot, the restricted policy, `--backend vercel-sandbox`, turns over the link, the 5-minute idle stop booked in the ledger, the wake with the runner started again, the sweep, the token in no call, file, log or event); `apps/web/test/harden-vercel.test.tsx` (the stories). Where it differs from the scope above:
- **The SDK is a port.** `drivers/vercel/port.ts` is what the driver uses of `@vercel/sandbox`; `sdk.ts` adapts the real package, installed with npm into `<home>/deps` at first use (`VERCEL_SANDBOX_SDK_VERSION`, 5.0.0; it has 14 dependencies, so npm is needed). No package was added to the workspace: tests use the scripted client, and the live check installs the real one into its own home.
- **Loaded in the app, hidden in development.** The Vercel backend is loaded whenever the Fake provider is off (it is listed off until a person turns it on); beside the Fake provider only when a test or the live check sets `vercelDriverSeam.load`, so the scripted backend keeps the page to itself in `pnpm dev`.
- **Nothing resumes a sandbox by itself.** The SDK resumes a stopped persistent sandbox on `runCommand` (types: "a persistent sandbox still auto-resumes on the first SDK call that needs a running session"). The driver checks the status first and refuses: a link to a stopped sandbox just ends, and only `resume` (through the gate) starts a run.
- **The link** (`link.ts`) is a detached `codeden runner-link` with `stdin: true`; one `writeStdin` request at a time carries everything written since the last (at most 1 MiB); the SDK sends the byte offset with each request and resends it across a dropped connection, and retries a 429 (the API client's own words), so the driver doesn't. A failed write ends the link (`onExit(null)`); the runner resumes by sequence on the next. The previous link's command id is kept in `<home>/harden-sandboxes/vercel/links.json` (ids only, 0600), so a restarted server kills it before opening a new one.
- **The runner snapshot** (`recipe.ts`, `prepare.ts`): from `vercel/sandbox/node:24` (Ubuntu 26.04, x64, Node 24, git, sudo; no python3, gcc or make, no agent CLIs), a 1-vCPU builder with an open network and its own tag (`codeharden.builder`, so the sweep never takes it for an orphan), this build's bundle uploaded (upstream's Docker context without its Dockerfile), one install script run as root (build tools, `npm install` so node-pty compiles, Google Chrome through Playwright because the runner launches the `chrome` channel and never downloads a browser, the pinned agent CLIs `VERCEL_RUNNER_PINS`, the two wrappers, git's system identity and `safe.directory` for the runner's folders), then `snapshot()` with a 10-day expiry from last use (under the 14 days after which Vercel removes a sandbox it can't resume), and the builder deleted *without* its snapshots. The digest covers the files, the script, the base image and the pins. One per region: the others there are deleted. A snapshot within a day of expiring is made again. `safe.directory` is set in the image rather than by the runner at start (same effect, nothing in the runner).
- **Prepare on the page.** `POST /api/harden/sandboxes/prepare` (after the readiness check and the spending cap) and `GET …/prepare?backend=` (`HardenPrepareStatus`); every preparation, a session's first start's included, is tracked by `CloudExecutionBackend.preparation` and shown on the "Runner image" row with its last lines.
- **The credential** is an access token with the team and project ids (`harden.vercel.token`, `.team-id`, `.project-id`, all three in the keychain, none shown back): the docs name access tokens for code that runs outside Vercel; an OIDC token works as the token too (it lasts 12 hours, which is why the page doesn't ask for one). The token is read for each use, given only to the SDK, and scrubbed from every message.
- **Plan detection** reads `billing.plan` from `GET https://api.vercel.com/v2/teams/<team id>` with the token (the SDK has no such call). Until it is read, runs are capped at 45 minutes and sizes at 4 vCPUs (Hobby's); `CloudBackendStatus.detail` says what was found ("Pro plan: runs up to 24 h").
- **The network policy** is `CloudSandboxSpec.network` (contracts first: `harden-sandboxes-network.ts`), applied at create: exact hosts as `{ allow: [...] }` (Vercel: "User-defined policies deny traffic by default"; an exact name doesn't match its subdomains), `allow-all` for "Open internet", `deny-all` for a list that is empty. The hosts are `HARDEN_SANDBOX_BASE_HOSTS` (GitHub, the registries, Ubuntu's archive), the session's *own* provider's `apiHosts` from the sign-in table (narrower than "each enabled provider": a sandbox serves one session), and the backend's extra hosts. A spec that leaves it out gets no network. The sign-in test's throwaway sandbox gets the base list and that provider's hosts.
- **The agent's notice** is a runner command, `harden.network`, sent with the credentials on every link; the runner adds `HARDEN_RESTRICTED_NETWORK_NOTICE` to each provider session's `systemPrompt` (`hardenSessionOptions`). The page shows the line ("What agents are told").
- **Prices** are one `HARDEN_SANDBOX_PRICES` row per region, from the pricing page's regional table (`VERCEL_REGION_RATES`, 19 regions, all offered); "the provider's default" is priced as iad1. Pro's data transfer is "Included in Flat Rate CDN", so it is priced at 0.
- **Deadlines and estimates** (for the review's driver contract): every call the driver makes has a deadline (`drivers/vercel/deadline.ts`: 60 s for an API call or a handle's method, a stdin write included; longer for the runner snapshot's create, upload, install exit and snapshot); only `logs()` streams are open-ended, ended by their caller's signal. A create that fails after Vercel may have made the sandbox (past its deadline, or a run that never started) deletes it by name before it throws, and so does the builder's, so a throwaway sandbox (the sign-in test's included) is never left behind by the driver. `hourlyEstimateUsd` gives an hour at each offered region's own rates.
- **Not in this phase:** the user's git name and email in the sandbox's git config (the image's system identity is "CodeHarden"); the runner log view (C8's scope). `lifecycle.ts` was 434 lines (423 before), over the ~400 guideline; "Review fixes 2" moved the run cap to `lifecycle-run-cap.ts`, which leaves it at 370.
- **Call sites:** `contracts/src/index.ts` (two exports), `runner/src/commands.ts` (the `case`), each a `CALL_SITES` entry.

**What C8 should know.** See the design's §13 ("For C8"). Done in C8 (below).

**Size.** About 2,500–3,500 lines. **Depends on:** C4, C6. **Needs the owner:** a Vercel account, team and project, and an access token for the manual check (Hobby is enough to try).

## Review fixes 2 (after C6, beside C7)

A second independent review of C5, the first review's fixes and C6 found the credential path sound, one blocker in the push rule and nine other findings. Each is fixed on `feature/cloud-sandboxes` with a regression test built from the review's probes; the fixes were merged with C7 as it landed. What changed in behaviour:

- **A sandbox's push is named by the server and reads nothing of the clone's** (F1, the blocker). Git applies its own push mappings to a refspec without a colon (`remote.origin.push`; `push.default=upstream` with `branch.<b>.merge`), so a push the rule allowed could land on the default branch; and a git config padded past the inspect's 4,000 entries hid a second `origin` with a `pushurl` from the rule. Now the push rule never sends `git.push` to a sandbox's runner: an allowed push becomes `harden.git.push` (`packages/contracts/src/harden-sandboxes-push.ts`): the project's literal URL, the session's own branch as the server assigned it, the brokered credential. The runner (`apps/runner/src/harden/push.ts`) reads the commit of the clone's `refs/heads/<branch>` (no credential), makes a throwaway bare git folder that borrows the clone's objects (`GIT_ALTERNATE_OBJECT_DIRECTORIES`), and pushes `<commit>:refs/heads/<branch>` to the URL from there with system and global config off (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_SYSTEM` and `GIT_CONFIG_GLOBAL` an empty file), an empty `HOME`, every `GIT_*` variable of the runner's environment dropped, an empty `core.hooksPath`, `--no-verify`, no submodules, tags or signing. So no config key, include (`include.path`, `includeIf`), URL rewrite, push URL, mapping, hook, credential helper, proxy or CA setting of the clone or the sandbox user is read for it; with a full refspec git applies no mapping, and with a URL no `remote.*` key applies. Afterwards the clone's `origin/<branch>` and upstream are written as a push in the clone would (with its hooks off). The rule still refuses what it refused, plus `remote.origin.push`, `remote.origin.vcs`, `remote.origin.receivepack`, `push.default=upstream`/`tracking`, and a listing the runner marks `truncated` (over 4,000 entries, a key or value cut short, more than 64 hooks, or a listing git stopped part way): a listing that isn't whole is a refusal, never an ok. The runner's environment proxies (`HTTPS_PROXY`) are its own and still apply; C8's proxy injection relies on that.
- **The session's branch is the server's** (F10). `clone-workspace.ts` (one call site, `hardenClonedBranch`) records the branch the server asked for as `session.branch`; when the sandbox's runner reported another one (or the server named none), that session's pushes are refused with the reason. The refusal is in memory (`session-branch.ts`); after a restart the push still goes only to the server's branch name.
- **Install scripts stay off whatever the repository says** (F2, F6). A project's `.npmrc`, `.yarnrc`, `.yarnrc.yml` or `pnpm-workspace.yaml` beats the user-level files. While scripts are off the runner also sets `npm_config_ignore_scripts=true`, `pnpm_config_ignore_scripts=true`, `YARN_ENABLE_SCRIPTS=false` and `YARN_IGNORE_SCRIPTS=true` for every provider session and, in a sandbox's own runner process (`main.ts`, `hardenProcessEnv`), in its environment, which setup commands, the dev preview's prepare step, terminals and the providers inherit. A sandbox's runner starts with scripts off (files and variables) and only a delivered `allow: true` lifts them, so a delivery that fails or is late leaves them off. Checked with real offline installs of a `file:` dependency whose `postinstall` leaves a marker: npm 11 (the variable beats a project `.npmrc`), pnpm 10.12 (`npm_config_ignore_scripts` beats a project `.npmrc` and an allow-list, `pnpm_config_*` is unknown to it) and pnpm 12.18 (`pnpm_config_ignore_scripts` beats the project's `pnpm-workspace.yaml`, `npm_config_*` doesn't). **Not covered:** pnpm 10 with `ignoreScripts: false` in the project's own `pnpm-workspace.yaml` (that file beats its environment; a global pnpmfile didn't stop it either); Yarn (not installed here, its variables are from Yarn's documentation, not run); Bun (not in the sandbox image).
- **A month is never uncountable for good** (F3). A run booked usage-unknown carries its own region (its live row's, else where the backend puts new sandboxes), and `CloudExecutionBackend.hourlyUpperUsd` falls back to the backend's highest bound over its regions; the driver contract asks that bound for every size in every region a driver offers and its default. A month that still can't be counted (a run booked before this, with no bound) names the run (`HardenBackendSpend.uncountableRun`), and on this computer the page takes what the provider billed for it (`POST /api/harden/sandboxes/ledger/settle`, `HardenSettleRun`): its rows become `entered` and the month counts again. A known cost is never overwritten; another device gets 403.
- **A hung provider call fails by its deadline** (F4). `CloudExecutionBackend` wraps its driver in `driver-deadline.ts`: every provider call has a deadline (30 s to read, 60 s to stop or remove, 120 s to make or resume, 30 min to prepare the image), after which it fails with a reason naming the call. One sandbox's failure ends only its own step of the tick (the others and the other backends go on), and a message to a sandbox whose stop failed gets 503 `sandbox_unavailable` saying so instead of hanging. The driver contract checks the generic layer against a driver whose every call never answers, and a driver's test may script a real hang (`hang`). Tests use a manual timer (`useHardenDeadlineTimer`).
- **No extension at the spending cap** (F5). While the cap refuses work, a running turn's run isn't extended: it ends at its current expiry, its provider stops it and the sandbox is held (`resume_held`), as the timeline says once per run (`cap_not_extended`). The run cap code moved to `lifecycle-run-cap.ts`, which brings `lifecycle.ts` back under 400 lines.
- **The sign-in test leaves nothing** (F7). Its throwaway sandbox is labelled `SIGN_IN_TEST_PROJECT`; on every exit the test removes the one it got and any other carrying its record label (a provisioning that failed after the provider made one), and the hourly sweep removes sign-in sandboxes older than ten minutes with their disks. One test at a time, at most six in ten minutes (`sign-in/test-gate.ts`), and starting one is this computer only.
- **One slow sandbox runner doesn't stall the dev previews** (F8). The preview tick looks at a sandbox's preview beside its loop, one ask at a time per preview, with a 5 s deadline; local previews never wait on a sandbox.
- **The phases text** (F9): the C6 scope bullet now says what was built (a token is only one a person stored; nothing is found in the server's environment or captured from a terminal).
- **Tests:** `apps/runner/test/harden-push.test.ts` (real git, local bare repositories: the control, both P1 variants with a dry run showing the clone's own push would reach main, P2's padding, `insteadOf`/`pushInsteadOf`, includes, a symbolic HEAD and branch ref, hooks in `.git/hooks` and under `core.hooksPath`, no force, refused shapes), `harden-install-scripts.test.ts` (P3 with npm and pnpm, the start-off rule), `harden-sandbox.test.ts` (P2's truncated inspect); `apps/server/test/harden-sandbox-push-rule.test.ts` (the new table rows, a truncated listing, F10, a real push through the scripted sandbox that leaves main alone, the home runner unchanged), `harden-sandboxes-review2.test.ts` (P4 on a region-priced and a driver-priced backend, settling a run, F4's three cases, F5), `harden-sandboxes-driver-contract.test.ts` and `support/driver-contract.ts` (bounds, deadlines), `harden-sandbox-sign-in.test.ts` (F7), `harden-preview-sandbox.test.ts` (F8); `apps/web/test/harden-sandboxes-cost.test.tsx` (the settle row), `harden-sign-in.test.tsx` (the test button from another device); contracts round trips.
- **Call sites:** `services/sessions/clone-workspace.ts` (`hardenClonedBranch`), `runner/src/commands.ts` (`case "harden.git.push"`), `contracts/src/index.ts` (the push contract), each a `CALL_SITES` entry.
- **The first review's notes, again.** I2's residual (a turn the runner keeps "running" kept its sandbox billing, extended, at the cap) is bounded now by the run's current expiry (F5). I5's residual (a usage-unknown run left a region-priced month uncountable) is closed by F3. Still true: a sandbox runner is trusted for its session's turn status below the cap, and the brokered token sits in the push's git process environment while it runs (upstream's §9.2, row A), which the agent, as the same user, could read; branch protection on GitHub stays the real boundary.

**What C8 and C10 must respect about the push.** A sandbox's push is always `harden.git.push` from the throwaway folder. C8's token injected at Vercel's proxy has to work for a push that carries no credential of its own and reads no git config: inject on the request to the literal `https://github.com/<owner>/<repo>.git` URL (the runner's own proxy variables still apply), not through a credential helper, `http.extraHeader` or `url.*` in the clone. C10's handover by pushing the session's branch must go through the push rule and `harden.git.push` like any other push (never a `git push` in the clone, never to a branch the server didn't assign, never forced); if it needs the branch's upstream recorded, `harden.git.push` already writes it.

## C8. Credentials injected at Vercel's proxy

**Title:** `feat: GitHub token and API keys injected at Vercel's proxy, never entering the sandbox`

**Why.** Take what Vercel offers: credentials an agent in the sandbox can't read.

**Scope.**
- The brokered GitHub token per operation (§9.5): a placeholder rule matched on the exact `authorization` header for GitHub's git hosts, laid over the base policy, removed in a `finally` with retries, operations serialised per sandbox; the runner's helper hands git the placeholder.
- Key delivery "At Vercel's proxy" (§9.2): placeholders in the sandbox, `transform` rules per provider host, the CA trust each CLI needs (`NODE_USE_SYSTEM_CA=1` or the CLI's own setting), per provider and only where §13 showed it works.
- Live policy changes (`allow-list-live`): an edited host list applies to running sandboxes.
- The runner log view on the Sandboxes page.

**Acceptance criteria.**
- [x] Unit tests against the fake SDK client: the policy for a clone and a push carries the placeholder rule only for the operation's duration; a failed removal is retried and then reported; two operations on one sandbox never overlap; placeholders, never the token or keys, reach the runner.
- [x] Switching key delivery back to "over the link" removes the rules.
- [x] (Added with the brief) Only the right hosts get a rule; the base policy is the same before and after; a failed removal that can't be confirmed stops the sandbox; an update that fails leaves no rule assumed absent; live host-list edits reach running sandboxes; the runner log view redacts a secret.
- [x] (Added with the brief) The live mechanism check with fake values (§13, "C8's live check").
- [ ] Manual: a real clone and push, and a real CLI turn with an injected key (the owner's account; steps in PR #67's description).

**Size.** About 1,000–1,800 lines. **Depends on:** C7. **Needs the owner:** nothing more (question 2 decided).

**Built in C8** (on `feature/cloud-sandboxes`, PR #67). Tests: `packages/contracts/test/harden-sandboxes-proxy.test.ts` (round trips, an older sign-in file, the key table against the sign-in table); `apps/server/test/harden-vercel-proxy.test.ts` (over the scripted SDK with its proxy, `test/support/fake-vercel-proxy.ts`: a clone's and a push's rule, its hosts, paths and methods, the base policy unchanged after, writes to the session only, the token and keys only in policy updates, a removal retried, one that can't be confirmed stopping the sandbox, a failed add treated as live, two operations serialised, a backend that can't inject, the hooks carrying a push through the rule and the broker, keys at the proxy and back, a subscription token never injected, live host edits running and stopped, narrower and wider failures, the runner log bounded and redacted and never waking a sandbox); `harden-sandbox-sign-in.test.ts` (the delivery switch is this computer only and refused where nothing injects); `apps/web/test/harden-proxy.test.tsx` (the stories). Where it differs from the scope above:
- **Design.** `apps/server/src/harden/sandboxes/injection/`: `lanes.ts` (one writer per sandbox's policy, built from the server's own copy; removal confirmed by behaviour, three tries, then fail closed through the lifecycle's stop, `policy_stop`), `github.ts` (the token per operation), `keys.ts` (keys at the proxy, the page's view), `apply.ts` (a delivery switch and a network edit applied to sandboxes). The driver interface gained `setPolicy`, `probe` and `runnerLog` (deadlined like every call); the Vercel driver's API plumbing moved to `drivers/vercel/api.ts` and the policy mapping and the probe to `proxy.ts`, which brings `driver.ts` back under 400 lines.
- **The token's rule is on the running session only** (`Session.update`), never saved, so neither a stop nor a crash can carry it into the next run; every link rewrites the whole policy (saved), which also clears a rule left by an operation the server didn't see end. Only `github.com` gets a rule: a traced clone contacts no other host (§9.5 "Built in C8").
- **The hook returns a result.** The C6 hook only replaced a command; C8 needs the operation's end, so `RunnerClient.request` now returns the hook's result when it carries a command (one changed line in `runner/client.ts`, its `CALL_SITES` entry updated); the hook sends what it carries through `request` again, marked so it passes once.
- **Keys**: confirmed for Claude Code's, Codex's and OpenCode's API keys (the live check); the runner gets placeholders and the CA variables. The view says what injection means and shows the live check's note (Codex's slower first request: its WebSocket is refused at the proxy).
- **Live policy changes** apply on save (`page-settings.ts`); the settings and sign-in answers carry `applied` (`HardenPolicyApplied`), which the page shows. A stricter change that fails stops the running sandbox; the first write since a server start counts as stricter (what was there isn't known).
- **The runner log** reads `logs()` of the runner's command for 2 s when the person opens it; `HardenLiveSandbox.runnerLog` says which rows have one.
- **Call sites:** `contracts/src/index.ts` (the proxy contract), `server/src/runner/client.ts` (the hook's result), each a `CALL_SITES` entry.

**What C9 and C10 should know.** C9: Vercel's proxy terminates TLS only for domains with rules, so a public port URL is unaffected by them; a preview's token gate should not reuse the placeholder format (`HARDEN_PLACEHOLDER`). `driver.setPolicy` replaces the whole policy, so anything C9 adds to a sandbox's network must go through `PolicyLanes` (`sandboxes.injection.lanes`) and its server-side copy, never a separate `update`; `Sandbox.update({ ports })` doesn't touch the policy. C10: the handover's push is `harden.git.push` through the runner hook, so on Vercel it gets the token at the proxy, holds the sandbox's lane for its duration and fails closed like any push; a handover to Vercel clones through `workspace.prepare` the same way. Nothing in C10 should send a credential to a sandbox runner other than through those two commands.

## Review fixes 3 (the review of C7, after C8)

An independent review of C7 (the 5-minute stops, Vercel Sandbox and the second fixes) found no blocker, four important findings and nine minor ones. Each is fixed on `feature/cloud-sandboxes` with a regression test, except where noted. What changed in behaviour:

- **The link sends bytes** (I1). A batch cut at 1 MiB inside a UTF-8 character arrived as two replacement characters; the port's `writeStdin` now takes a `Uint8Array`. At most 64 MiB may wait before the link is ended and made again (M8). Test: `harden-vercel-review3.test.ts` (a multi-byte character on the edge, a frame bigger than a batch).
- **A create past its deadline leaves nothing running** (I2). The driver's `nameFor(recordId)` names a sandbox before it is made; the generic layer books the name in the backend's book first. A create that fails or outlives the generic deadline is marked abandoned there and reclaimed at once (`reclaimCreate`: its run booked, then removed), and the sweep removes whatever shows up by that name later, whatever its age. The Vercel driver's own create stays within 100 s (the generic deadline is 120 s). Test: a create held past its deadline, reclaimed, then made by the provider and swept.
- **Snapshot storage is booked** (I3): `storage-booking.ts`, hourly beside the sweep, from the driver's `storage()` (Vercel: `Snapshot.list` per sandbox and the runner images); unknown sizes at the disk's bound. Test: a 5 GB disk kept for November adds about $0.40; the runner image counts; a forged sandbox's doesn't; booking twice adds nothing.
- **The restricted network says what it does** (I4): the design's §1 row 16 and §9.3 ("What it does not prevent"), the network setting's help and the picker's tooltip say that data can still go out through allowed hosts and that matching is by the TLS name. Host-pinning rules on every allowed host would terminate TLS for all of them and break toolchains with their own trust stores (Java's), so they aren't the default; the limit and what would close it are written down. On hosts with a rule (C8's) the proxy refuses a fronted `Host` (seen live).
- **No call resumes a stopped sandbox** (M1): commands, files, extension and snapshots go through `currentSession()`. Test: a scripted SDK object whose session refuses (410) sees no resume.
- **A carried answer says who answered** (M2): "The project manager answered your question" for a PM's answer. Test: `harden-sandboxes-wait-stop.test.ts`.
- **The live-check scripts** (M3) remove their home and the credential folder when taking the token, starting the server or installing the SDK fails, and pass `--` before the repository to `git clone`. Not run again after the change (they bill the account).
- **The on-demand SDK is pinned whole** (M4): an `npm ci --ignore-scripts` of a shipped lockfile (48 packages with integrity hashes, none with an install script) in `<home>/deps/vercel-sdk`; checked with a real install here. What stays floating in the runner image, and why: the design's §5 "Corrected in C7". Test: the lock holds the pinned version, every package from the registry with an integrity hash and no install script.
- **Preparing the runner image** (M5) is this computer only, and its builder's run is booked before the builder is removed (`prepare(onProgress, { beforeRemove })`). Tests: `harden-vercel-session.test.ts`.
- **Data transfer by plan** (M6): the driver's `transferGbUsd` (0 on Pro and Hobby, the region's rate on Enterprise and when the plan isn't known). Tests: the rate per plan and an Enterprise run's egress.
- **Only sandboxes this install made count** (M7): `created-book.ts`; `listOwn` trusts the install label only with the book (a server from before it adopts what it finds once). Tests: a forged label is ignored by listing, the sweep, the page and storage; the four tests that put a sandbox in place by hand now book it as a provision would.
- **A new link waits for the old one to be gone** (M8): `link-open.ts`; one open at a time per sandbox. Test: a kill that fails keeps the new link closed; once it works, the old one is killed first.
- **Nits** (M9): `drivers/vercel/driver.ts` 388 lines (`api.ts`, `link-open.ts`, `proxy.ts`, `storage.ts`, `identity.ts` split out), `compute.ts` 373 (`compute-days.ts`), `dev-preview-service.ts` 413 from 462 (`preview-tick.ts`; still a little over); `HardenPushBranch` refuses a leading dot. Not changed: the session-branch mismatch notes aren't pruned on purpose (dropping one would let that session push again), and the per-call deadlines in `deadline.ts` and `link.ts` still arm real, unref'd, cleared timers that the unit suites never wait on.
- **The person's git identity in Vercel sandboxes** (C7's own report): `CloudSandboxSpec.gitIdentity`, read from this computer's `git config` at each making (`git-identity.ts`), set with `git config --global` in the sandbox user's home, as upstream does for Docker. Not live-checked.
- **What stays open** is written in the design's §9.4 and on the page ("What sandboxes don't protect against").
- **Call sites:** none new.

## C9. Public preview URLs

**Title:** `feat: opt-in public preview URLs with a token gate`

**Why.** Opening a sandbox's dev server in the user's own browser or phone.

**Scope.** The runner's token gate in front of the preview port; `openPort`/`closePort` per driver (Vercel `update({ ports })`); the URL shown once with copy; revoked on stop; this computer only; never for factory or automation sessions; off by default.

**Acceptance criteria.**
- [ ] Gate tests: no token → 401; the one-time `?t=` sets an HttpOnly cookie; a stopped preview's token stops working.
- [ ] The setting can't be turned on from a remote device or by an agent tool.

**Size.** About 800–1,500 lines. **Depends on:** C5, C7. **Needs the owner:** nothing more (question 4 decided).

## C10. Continue a running session elsewhere

**Title:** `feat: hand a running session over to another place it can run`

**Why.** §8.3 option B.

**Scope.** The dialog; the `wip:` commit (after asking) and the brokered push; a new session on the target with the brief; the old one read-only, its sandbox released by the archive rule; works between any two places, local included.

**Acceptance criteria.**
- [ ] Fake provider, local → fake sandbox and back: branch pushed, new session starts on the branch with the brief, old session read-only.
- [ ] Uncommitted work is never dropped silently.

**Size.** About 1,000–1,800 lines. **Depends on:** C3. **Needs the owner:** nothing more (question 5 decided).

## C11. Cloudflare backend

**Title:** `feat: Cloudflare Containers execution backend`

**Why.** The owner's second provider.

**Scope.** The Worker and Durable Object template (`scripts/harden/cloudflare-worker/`) per the option chosen in §6.2, with deploy steps (the user runs `wrangler`); the driver (`drivers/cloudflare/`): link over the Worker's WebSocket, start with the runner as entrypoint and `enableInternet`, snapshot before planned stops, R2 backups at checkpoints, GraphQL metrics, the instance list for the sweep; capabilities from §6.1; injection through `interceptOutboundHttps` if question 2 allows it.

**Acceptance criteria.**
- [ ] Unit tests against a fake Worker: link, a Durable Object restart (re-link), stop with snapshot, an unplanned restart restored from the last backup with the loss reported.
- [ ] Restore never rewinds a journal the server acknowledged: with the server at sequence 150 and a backup taken at 100, the restored runner reports a new journal id, the session is re-routed to it before any event, and its first events are stored (none dropped as repeats); a planned stop's snapshot resumes the same journal with no gap.
- [ ] Backups contain no runner state folder (a test lists the archive).
- [ ] The Worker's secret is in no log, event or Worker response.
- [ ] Manual check with the owner's account.

**Size.** About 2,500–3,500 lines. **Depends on:** C7 (shares the layer and its tests). **Needs the owner:** a Cloudflare account on Workers Paid, and a deploy (question 6 decided: option B if Access passes WebSockets, else A).

## Later, not planned yet

- Forking a session in a cloud sandbox (`Sandbox.fork` with a reset journal, so the new runner reports a new id; Cloudflare from a snapshot).
- User-level agent config in sandboxes, by adopting upstream's provider-home module when it lands.
- More drivers on the same layer (Upstash Box when upstream builds it, others on request).
- Agent processes as a separate Linux user in the sandbox (`createUser` on Vercel).
- Warm sandboxes per project.
- GitHub App installation tokens narrowed per operation, and signed commits through the Git Data API (§9.5, question 10).
- An OpenTelemetry export of sessions, if the owner wants traces somewhere other than this computer (§10.2).

## Offers to upstream (outside this list)

Three small pull requests, each prepared on a branch and sent only with the owner's approval: a multi-backend `SandboxService` with `SandboxRef` as a union; the per-session placement field; env-only `runner.credentials`. Each one upstream merges lets the fork delete a wrapper or a duplicate on a later sync.

