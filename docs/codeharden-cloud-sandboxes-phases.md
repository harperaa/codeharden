# Cloud sandbox runners: phased plan

> Status: **in progress**. **Built: C1, C2, C3.** The phases of [codeharden-cloud-sandboxes.md](codeharden-cloud-sandboxes.md) (the design; section numbers below are its own), written as issue drafts. The owner asked for the whole feature to be reviewed working in one place, so the phases are built in order on one integration branch, `feature/cloud-sandboxes`, with one pull request into `harden` that stays a draft until the owner's review; each phase is its own commits there, well under 5,000 changed lines. C1–C5 need no account and no owner decision; everything testable runs in `pnpm test` with the Fake provider and the scripted fake driver, no network and no real timers.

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
- [ ] With the fake driver and the test clock: idle → stop after N minutes; a message wakes it and the session resumes; a run cap rolls over after the turn; a turn running at the cap is resumed with "you were interrupted".
- [ ] The cap queues the fifth start and starts it when one stops.
- [ ] The sweep stops only this install's labelled sandboxes without a live session and never deletes one.
- [ ] Ledger rows for a finished run equal the scripted usage × the price table; reports show them as estimated; a budget alert fires on compute alone.
- [ ] Runs at 23:50 and 00:05 (`CODEDEN_TEST_CLOCK`) book usage to the right day.

**Size.** About 2,000–3,000 lines. **Depends on:** C3. **Needs the owner:** nothing (question 3 decided: a $20 monthly cap per backend, enforced in this phase).

## C5. Dev preview in sandboxes

**Title:** `feat: dev previews for sessions that run in a sandbox`

**Why.** Today a session without a local worktree can't have a dev preview (upstream's eligibility rule), so Docker and cloud sessions lose it.

**Scope.**
- Runner commands `harden.preview.start/stop/status` (a fork file), started only through `starter.ts` with the command from `<home>/dev-preview.json`; the same process-family rules as `process-table.ts`.
- The browser panel opens it on the sandbox's `localhost`; the Dev Servers page lists it with its backend; stop is the owning switch's off path.
- Idle detection counts a running preview as activity.

**Out of scope.** Public URLs (C9).

**Acceptance criteria.**
- [ ] With the fake backend, a confirmed project's preview starts in the sandbox, shows in the panel and on the Dev Servers page, and stops from both.
- [ ] No command is ever read from the repository or accepted from a request or a tool (the existing dev-preview tests extended to the runner path).
- [ ] Works for Docker sessions too.

**Size.** About 1,200–2,000 lines. **Depends on:** C1 (C4 for idle). **Needs the owner:** nothing.

## C6. Provider credentials, git rules and install scripts in sandboxes

**Title:** `feat: provider credentials, branch-only pushes and install-script control for sandboxed sessions`

**Why.** Without credentials only credential-free providers (the Fake) run in sandboxes (upstream's 4b); and once real agents run there, the push path and package installs need the rules of §9.5 and §9.6.

**Scope.**
- Keychain entries per provider for sandboxes (§9.2 table); the Sandboxes page's "Provider sign-in for sandboxes" with a test (a throwaway sandbox runs `<cli> --version` and its auth status, no model call; on the fake backend a scripted check).
- `harden.credentials` runner command (memory only, never journaled or logged), merged into each provider process's env by the runner.
- Claude's default per the owner's decision (design §9.2): the subscription token when one is available (held in the keychain, found in the server's environment and confirmed by the user, or created from a signed-in subscription with `claude setup-token` in a CodeHarden terminal on the home runner, whose output for that run is captured into the keychain and not kept as scrollback), else an API key; the other choice always offered; the token's expiry reminder.
- The wrapper's availability rule per provider; Docker uses it too, replacing upstream's `credentialFree` refusal through the wrapper.
- The push rule (§9.5): a check in front of upstream's broker (one call site in `services/git-broker.ts`) that allows a sandbox runner's push only for the session's own branch, never the default branch or `main`/`master`, no force, tags, deletes or refspecs, to the literal GitHub URL, refused when the clone's git config has a `url.*` rewrite.
- The default branch's protection and whether a ruleset requires signed commits, read once per project and shown on the project and the Sandboxes page.
- Install scripts (§9.6): the runner's settings step before setup, the per-project switch, the setup failure hint.

**Out of scope.** File logins and the broker (upstream's `agent-execution.md`); proxy injection (C8); GitHub App tokens and signed commits (Later).

**Acceptance criteria.**
- [ ] A test provider that reads its key from env starts in a fake sandbox only after a key is set; without one the picker shows the reason.
- [ ] The key is in no event, journal, log, settings file, command argument or sandbox env at creation (test greps).
- [ ] A new link after a restart re-sends credentials before any session starts.
- [ ] Push-rule table tests: the session's branch passes; the default branch, `MAIN`, a `+` refspec, a tag, a delete, another branch and a clone with an `insteadOf` rewrite are refused with a reason; home-runner pushes are unchanged.
- [ ] An unprotected default branch shows the warning (scripted GitHub client).
- [ ] With install scripts off, a fixture package's `postinstall` doesn't run and `npm run` scripts do; the settings step run twice leaves each file with one line.

**Size.** About 2,000–2,800 lines. **Depends on:** C2. **Needs the owner:** nothing more (question 1 decided 2026-11-28).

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
- [ ] Unit tests against a fake SDK client: create, link, a dropped link re-opened (old command killed), stdin batching and resend by offset, stop and resume (runner restarted, session resumed), a run cap, remove with snapshots, the sweep, a 429.
- [ ] The token is in no argument, env, snapshot file list, log or event (tests over the fake client's recorded calls).
- [ ] The owner runs the manual check; its results (round trip, live `logs()`, plan detection, image choice) are recorded in the design (§13).

**Size.** About 2,500–3,500 lines. **Depends on:** C4, C6. **Needs the owner:** a Vercel account, team and project, and an access token for the manual check (Hobby is enough to try).

## C8. Credentials injected at Vercel's proxy

**Title:** `feat: GitHub token and API keys injected at Vercel's proxy, never entering the sandbox`

**Why.** Take what Vercel offers: credentials an agent in the sandbox can't read.

**Scope.**
- The brokered GitHub token per operation (§9.5): a placeholder rule matched on the exact `authorization` header for GitHub's git hosts, laid over the base policy, removed in a `finally` with retries, operations serialised per sandbox; the runner's helper hands git the placeholder.
- Key delivery "At Vercel's proxy" (§9.2): placeholders in the sandbox, `transform` rules per provider host, the CA trust each CLI needs (`NODE_USE_SYSTEM_CA=1` or the CLI's own setting), per provider and only where §13 showed it works.
- Live policy changes (`allow-list-live`): an edited host list applies to running sandboxes.
- The runner log view on the Sandboxes page.

**Acceptance criteria.**
- [ ] Unit tests against the fake SDK client: the policy for a clone and a push carries the placeholder rule only for the operation's duration; a failed removal is retried and then reported; two operations on one sandbox never overlap; placeholders, never the token or keys, reach the runner.
- [ ] Switching key delivery back to "over the link" removes the rules.
- [ ] Manual: a real clone and push, and a real CLI turn with an injected key (the owner's account).

**Size.** About 1,000–1,800 lines. **Depends on:** C7. **Needs the owner:** nothing more (question 2 decided).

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

