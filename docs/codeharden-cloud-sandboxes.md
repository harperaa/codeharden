# Cloud sandbox runners (Vercel first): design and plan

> Status: **in progress on `feature/cloud-sandboxes`** (PR #67), one integration branch and one pull request into `harden` that the owner reviews when every phase is built. **Built: C1** (the neutral layer and the scripted fake backend, from PR #65), **C2** (Settings › Sandboxes), **C3** (the "Runs on" picker), **C4** (lifecycle, live stats, the compute ledger and spending caps) **and C5** (dev previews in sandboxes), **then the review fixes of C1–C4** (§10.3, "Changed by the review fixes"), **C6** (provider sign-in, the push rule, branch protection and install scripts; §9.2, §9.5, §9.6 "Built in C6"), **the 5-minute stops** (§10.1) **, C7** (Vercel Sandbox and the restricted network; §5 "Corrected in C7", §13 for the live check's results) **and C8** (the GitHub token and API keys at Vercel's proxy, live policy changes, the runner log; §5 "Corrected in C8", §9.2 and §9.5 "Built in C8", §13 "C8's live check"), **then the review of C7's fixes, C9** (opt-in public preview links behind the runner's token gate; §5 "Corrected in C9", §10.4 "Built in C9") **and C10** ("Continue on …"; §8.3 "Built in C10"). C11 (Cloudflare) is not built. Proposed 2026-11-28 from a design spike; **the owner decided every question in §14 on 2026-11-28**. Sections marked **Built in C…** describe the code as it is where it differs from the text first written here. Fork-only (CodeHarden, branch `harden`). It builds on upstream's [remote-runners.md](remote-runners.md) and changes none of it. Items marked **Needs the owner's decision** stay unbuilt until the owner decides; every other choice is a default the owner can override. Provider facts are marked **[docs]** (read in the official docs on 2026-11-28), **[types]** (read in the published SDK type definitions) or **[not verified]**. Versions and links are in §16.

The owner's request: run sessions in **Vercel Sandbox** first and **Cloudflare** second, behind one layer that takes more providers later. All configuration goes on a new **Settings › Sandboxes** page. A dropdown at the bottom of the chat chooses where the work runs. Nothing that works today is lost, and what the providers offer (metrics, cost, logs, snapshots, preview URLs, network policy) shows up in CodeHarden.

## 1. Decisions at a glance

| # | Question | Decision | Why, in one line |
|---|---|---|---|
| 1 | Fork or upstream? | **Fork-only, in fork-owned files** (`harden-*` contracts, `apps/server/src/harden/sandboxes/`, `apps/web/src/components/harden/sandboxes/`, `apps/runner/src/harden/`), reached from upstream files through one-line call sites listed in the drift guard's `CALL_SITES` | Upstream's phases 4b–8 then merge with the fewest conflicts. §11 lists each expected conflict and what to offer upstream instead |
| 2 | What runs in the sandbox | **The whole runner**, as in upstream's design: exec link, clone workspace, brokered git, MCP over the link, untrusted-runner checks | All of it is built and tested upstream (phases 1–4a); a cloud backend only adds provisioning and a link channel |
| 3 | Link on Vercel | **A detached `codeden runner-link` with an open stdin**: `runCommand({ detached: true, stdin: true })`, frames in with `writeStdin`, frames out from `logs()` | Full duplex through Vercel's API, no listener anywhere **[types]**; the 127.0.0.1 rule is unchanged |
| 4 | Link on Cloudflare | `Container.exec(…, { stdin: "pipe" })` is full duplex, but only callable **inside a Worker the user deploys**; the server would reach it over a WebSocket to that Worker. **Needs the owner's decision** (§6) | The Worker is a new internet-facing endpoint that controls sandboxes |
| 5 | Neutral layer | A **`CloudSandboxDriver`** per provider, adapted to upstream's `ExecutionBackend` by one generic `CloudExecutionBackend`; UI and orchestration read **`CloudCapabilities`**, never a backend id | Vercel is the first driver, Cloudflare the second, with no caller changes |
| 6 | Backend ids | `vercel-sandbox`, then `cloudflare-sandbox`; plus `fake-sandbox`, the scripted backend for development and tests (**built in C1**) | The owner's order: Vercel first. The fake backend has an id of its own so it never stands in for a real provider's row |
| 7 | Settings | **Settings › Sandboxes** holds everything: per-backend switch, credentials (OS keychain), connection test, region, size, lifetime, cap, idle timeout, image preparation, network policy, default backend, provider credentials, and the live sandboxes with Stop and Delete | One place; non-secret settings in `<home>/harden-sandboxes.json`, secrets only in the keychain |
| 8 | Picker | **"Runs on"** dropdown in the composer's footer: This computer, Docker, each enabled cloud backend, with the reason when one is unavailable | The owner's dropdown at the bottom of the chat. Orchestrator and PM chats show "This computer" with the reason, locked |
| 9 | Switching a running session | **Applies from the next session by default.** "Continue on …" in the same menu is an explicit **handoff**: push the branch, start a new session there with a brief, keep the old one read-only. **Needs the owner's decision** for a true move (§8.3) | Provider transcripts don't follow a session to another machine (upstream `agent-execution.md` §7) |
| 10 | Lifetime caps | Vercel sessions stop at 45 min (Hobby) or 24 h (Pro) **[docs]**. Sandboxes are **persistent**: the disk is snapshotted on stop and restored on resume, so the runner restarts and sessions continue through provider resume (the existing path) | Not a blocker; a running turn at the cap is interrupted, as after a restart |
| 11 | Provider credentials | Over the link into runner memory only (upstream §14). Vercel can also **inject API keys at its network proxy** so they never enter the sandbox **[docs]**: offered, off until the owner agrees (§9.2) | The credentials rule (§9.4); injection is stronger but hands the key to Vercel |
| 12 | Cost | **Compute ledger** of the fork's own, per sandbox session: Vercel's reported active CPU, wall time, memory and network priced from a dated price table, labelled `estimated`; budgets and factory limits add it | Vercel reports usage, not dollars **[types]** |
| 13 | Metrics | What the API reports (status, region, size, active CPU, network, expiry), plus **live CPU, memory and disk from the runner inside** (`harden.stats`), the same on every backend | Vercel's CPU and memory charts are dashboard-only **[docs]** |
| 14 | Preview URLs | **Off by default.** Dev servers are seen in the browser panel inside the sandbox. A public URL is opt-in per preview, behind a token gate the runner puts in front of the port | Vercel port URLs are public with no access control **[docs]** |
| 15 | Fork data | Its own SQLite file `<home>/harden-sandboxes.db`, not a Drizzle migration in `codeden.db` | The fork has no migrations of its own; one would sit in upstream's chain and break it on every sync |
| 16 | Outbound network | **Restricted by default** on backends that can enforce it: GitHub, the public package registries and the enabled providers' API hosts, plus hosts the user adds; "Open internet" is a switch per backend and per project (§9.3) | A run steered by what it reads can't open a connection to a host of its choosing. It narrows where data can go, it doesn't stop data leaving: the allowed hosts themselves take uploads (a push or a gist with any GitHub token the agent is handed, a package publish, a provider API with any key), and matching is by the TLS server name, so a host behind the same front as an allowed name may be reached (§9.3, "What it does not prevent") |
| 17 | Package install scripts | **Off in sandboxes for factory and automation sessions**, on for sessions a person starts; a per-project switch either way (§9.6) | A dependency's install script is the usual way a compromised package runs code |
| 18 | Git credentials on Vercel | The brokered per-operation token (upstream option A) is **swapped in at Vercel's proxy for a one-off placeholder**, so it never enters the sandbox; per-operation narrowing of the token's permissions needs a GitHub App: later, the owner's call (§9.5) | Today the token is in the git process's environment while it runs |
| 19 | Pushes from a sandbox | The app's push is only the session's own branch, never the default branch, no force, tags or deletes; the default branch's protection and the rulesets on other branches and tags are read and shown, since **GitHub's rulesets are the real boundary**: while a push's rule is live at the proxy, the token works for any ref of the repository, and the app only detects (reads every branch and tag before and after, holds the session with a security notice) (§9.5) | A rule in CodeHarden's code is a second layer, not GitHub's |

## 2. What exists, and what this plan adds

Upstream built phases 1–4a (remote-runners.md §18): several runners and routing, the exec link (`RunnerTransport`, `LinkProcess`, `codeden runner-link`), clone workspaces with brokered GitHub credentials, `fs.*` and `transfer.*`, MCP over the link, the `ExecutionBackend` interface, and the `docker` backend behind `Project.execution.backend`. Not built: provider credentials in sandboxes (4b, which waits on [agent-execution.md](agent-execution.md)), the picker and Settings › Runners (5), Upstash Box (6), lifecycle and compute cost (7), the self-hosting guide (8).

What the code fixes today, and the seam this plan uses for each:

| Today (upstream code) | Seam |
|---|---|
| `ProjectExecutionBackend = z.enum(["local", "docker"])`, `RunnerBackendId = z.enum(["local", "docker", "upstash-box"])` | Each enum spreads `HARDEN_SANDBOX_BACKEND_IDS` from `packages/contracts/src/harden-sandboxes.ts`: one line each, a `CALL_SITES` entry each |
| `SandboxRef` is Docker's (`backend: z.literal("docker")`, `container`, `volume`) and `ExecutionBackend.id` is `SandboxRef["backend"]` | `SandboxRef` becomes `z.discriminatedUnion("backend", [DockerSandboxRef, HardenSandboxRef])`; the record keeps an opaque string (`sandboxRef`), so nothing stored changes. **Built in C1:** `DockerSandboxRef` is upstream's object renamed in place; `HardenSandboxRef` keeps upstream's field names (`container` is the sandbox's name, `volume` is `<name>-disk`), so upstream code reading a `SandboxRef` compiles unchanged. `schema-core.ts` types `execution_backend` with `.$type<ProjectExecutionBackend>()` (a type only; drizzle-kit reports no change) |
| `SandboxService` drives one backend (`deps.docker`, `backend === "docker"` in `sandboxed`, `reattachAll`, `dockerStatus`) | Wrapped, not edited: `services/container.ts` builds `hardenSandboxes(upstreamSandboxService, cloud)`, which answers the same seven methods (`statuses`, `assertUsable`, `assertStartable`, `wants`, `place`, `reattach`, `release`, `recordFor`), passing local and Docker through untouched and handling cloud backends itself. One call site. **Built in C1:** a subclass, `HardenSandboxService extends SandboxService` (`apps/server/src/harden/sandboxes/wrapper.ts`), built by `hardenSandboxes({ hardenHome, ...upstream's deps })` in `server.ts`, not `container.ts`: the hub, the Fake flag and the home are there, and `SandboxService`'s private members keep a plain wrapper object from being typed as one. Every method sends local and Docker to `super` |
| `credentialFree` refusal in `place`/`assertStartable` | The wrapper decides for cloud backends from its own credential settings (§9); Docker keeps upstream's refusal until upstream's 4b or the fork's phase C6 |
| No per-session choice at start | The new-session request gains a fork field, `hardenPlacement` (§8) |
| `UsageEntry` is per turn, tokens only | A fork compute ledger beside it (§10) |

## 3. The provider-neutral layer

Contracts first, in `packages/contracts/src/harden-sandboxes.ts` (split into `harden-sandboxes-settings.ts` and `harden-sandboxes-usage.ts` if it passes ~400 lines), each with JSDoc and a round-trip test.

```ts
/** Cloud backends the fork adds; spread into upstream's backend enums. */
export const HARDEN_SANDBOX_BACKEND_IDS = ["vercel-sandbox", "cloudflare-sandbox"] as const;
export const CloudBackendId = z.enum(HARDEN_SANDBOX_BACKEND_IDS);

/** What a backend can do. The UI and orchestration branch on these, never on the id. */
export const CloudCapabilities = z.object({
  /** Full-duplex stdio to a process in the sandbox: required, or the backend is never offered. */
  stdioLink: z.boolean(),
  /** How long one run may last before the provider stops it; null when there is no cap. */
  maxRunMs: z.int().positive().nullable(),
  /** Whether a run can be extended while it runs, up to `maxRunMs`. */
  extendRun: z.boolean(),
  /** What a stop keeps: nothing, the disk, or the disk and memory. */
  stopKeeps: z.enum(["nothing", "disk", "disk-and-memory"]),
  /** Saved images of a sandbox that new sandboxes start from. */
  snapshots: z.boolean(),
  /** Copy a sandbox with its disk into a new one (session fork). */
  fork: z.boolean(),
  /** Usage the provider reports per run: when (live, after the run, never) for each figure. */
  usage: z.object({
    activeCpu: z.enum(["live", "after-run", "none"]),
    memory: z.enum(["live", "after-run", "none"]),
    network: z.enum(["live", "after-run", "none"]),
    cost: z.enum(["live", "after-run", "none"]),
  }),
  /** Output of a process in the sandbox can be read back (the runner's own log). */
  processLogs: z.boolean(),
  /** Public URLs for ports, how many, and whether the provider can require a token for them. */
  publicPorts: z.object({ max: z.int().nonnegative(), providerAuth: z.boolean() }),
  /** Outbound network control: none, a domain allow-list, or one that can change while running. */
  networkPolicy: z.enum(["none", "allow-list", "allow-list-live"]),
  /** API keys added to outbound requests by the provider's proxy, never entering the sandbox. */
  credentialInjection: z.boolean(),
  regions: z.array(z.object({ id: z.string(), label: z.string() })),
  sizes: z.array(SandboxSize), // { id, vcpus, memoryMb, label }
  arch: z.enum(["x64", "arm64"]),
});

/** One cloud sandbox, as the Sandboxes page and the session header show it. */
export const CloudSandboxSummary = z.object({
  backend: CloudBackendId,
  name: z.string(),                    // the provider's handle; never a credential
  recordId: Id.nullable(), sessionId: Id.nullable(), projectId: Id.nullable(),
  state: z.enum(["creating", "running", "stopping", "stopped", "failed", "gone"]),
  region: z.string().nullable(), vcpus: z.number().nullable(), memoryMb: z.int().nullable(),
  createdAt: Timestamp, runStartedAt: Timestamp.nullable(), runExpiresAt: Timestamp.nullable(),
  usage: CloudUsage,                   // activeCpuMs, wallMs, ingressBytes, egressBytes, each nullable
  costUsd: z.number().nonnegative().nullable(), costSource: z.enum(["estimated", "reported"]),
  version: z.string().nullable(),
});
```

Also in contracts: `CloudBackendSettings` (§7), `CloudBackendStatus` (upstream's `BackendStatus` codes plus `not_configured`, `signed_out`, `plan_limit`, `needs_decision`), `HardenPlacement` (§8), `ComputeUsageEntry` (§10), `RunnerStats` (§10.2), and the API shapes of `/api/harden/sandboxes/*`.

On the server, `apps/server/src/harden/sandboxes/`:

```ts
/** One cloud provider. Everything provider-specific lives behind this. */
export interface CloudSandboxDriver {
  readonly id: CloudBackendId;
  capabilities(settings: CloudBackendSettings): CloudCapabilities;
  /** Signed in, reachable, plan limits; never calls a model, never creates a sandbox. */
  test(): Promise<CloudBackendStatus>;
  /** Make the runner image or snapshot for this CodeHarden version and bundle (§5.4). */
  prepare(onProgress: (line: string) => void): Promise<{ image: string }>;
  create(spec: CloudSandboxSpec): Promise<{ name: string }>;   // labels, size, region, policy
  get(name: string): Promise<CloudSandboxSummary | null>;
  /** Start a run of a stopped sandbox; its disk comes back, its processes don't. */
  resume(name: string): Promise<void>;
  stop(name: string): Promise<void>;
  remove(name: string): Promise<void>;                        // with its snapshots
  list(installId: string): Promise<CloudSandboxSummary[]>;   // by label, for the sweep
  /** Run a command detached (the runner). */
  start(name: string, cmd: string[], opts: { cwd?: string }): Promise<{ id: string }>;
  /** Run a command with stdin, stdout and stderr held open: the link (§4). */
  exec(name: string, cmd: string[]): LinkProcess;
  logs?(name: string, commandId: string, signal: AbortSignal): AsyncIterable<string>;
  extend?(name: string, ms: number): Promise<void>;
  setNetworkPolicy?(name: string, policy: CloudNetworkPolicy): Promise<void>;
  openPort?(name: string, port: number): Promise<{ url: string }>;
  closePort?(name: string, port: number): Promise<void>;
}
```

`CloudExecutionBackend implements ExecutionBackend` (upstream's interface, unchanged) maps it: `provision` = `create` + `start` of `codeden-runner --home <home> --backend <id>` (the built-in providers load, so the real agent CLIs in the image are used; `--fake --no-builtin` only in development and tests, where the Fake provider is the only one); `openLink` = `{ kind: "exec", start: () => driver.exec(name, ["codeden", "runner-link", "--home", home]) }`; `state`/`start`/`stop`/`remove`/`list` map one to one. `LinkProcess` is synchronous (`ExecLinkConfig.start`), so a cloud `exec` returns PassThrough streams at once and connects behind them; a link that fails to open ends with `onExit(null)` and the client retries as for a dropped `docker exec`.

**The fake driver.** `drivers/fake.ts`, loaded only when the server has the Fake provider on (development and tests). Its "sandbox" is an in-process runner with its own home, as upstream's `remote-mcp.test.ts` uses; its capabilities are set by the test (a lifetime cap, `stopKeeps`, usage after the run, two public ports, an allow-list). It lets phases C1–C4 build and test everything with no account.

**Built in C1** (where the code differs from the sketches above):
- `HARDEN_SANDBOX_BACKEND_IDS` is `["fake-sandbox", "vercel-sandbox", "cloudflare-sandbox"]`. Only a backend with a registered driver is listed or selectable, so the two real ones can't be chosen until their phases.
- The contracts are `packages/contracts/src/harden-sandboxes.ts` (ids, `isCloudBackendId`, `SandboxSize`, `CloudCapabilities`, `CloudUsage`, `CloudSandboxState`, `CloudSandboxSummary`, `CloudSandboxSpec`, `HardenSandboxRef`, `hardenSandboxRefFor`) and `harden-sandboxes-status.ts` (`CloudBackendStatus`, in a file of its own so `execution.ts` and `harden-sandboxes.ts` don't import each other).
- `CloudSandboxDriver` (`apps/server/src/harden/sandboxes/driver.ts`) has no settings argument on `capabilities()` and no install id on `list()`: a driver lists this install's sandboxes by its own labels. It adds `runnerHome(name)`, the runner's home inside the sandbox.
- `CloudExecutionBackend` (`backend.ts`), the registry (`registry.ts`, which imports the fake driver's module only with the Fake provider on), `CloudSandboxes` (`cloud-sandboxes.ts`: place, reattach and release, reusing upstream's `checkClone`, `keptOutcome` and `deletedMessage`, so outcomes and messages are upstream's) and the fake driver (`drivers/fake.ts`, `drivers/fake-link.ts`) are in `apps/server/src/harden/sandboxes/`.
- The fake driver keeps a manifest beside each sandbox's disk (`<home>/harden-sandboxes/fake/<name>.json`: the spec and creation time, never a credential), so a driver in a new process finds it, stopped, and reattach resumes it on the same journal.
- A sandbox's runner loads the built-in adapters, except under the Fake provider (`--fake --no-builtin`).

## 4. The link, per provider

| | Docker (upstream) | Vercel Sandbox | Cloudflare (§6) |
|---|---|---|---|
| Start the link | `docker exec -i … codeden runner-link` | `runCommand({ cmd: "codeden", args: ["runner-link", …], detached: true, stdin: true })` **[types]** | `container.exec([...], { stdin: "pipe" })` in a Durable Object **[types]** |
| Frames to the runner | the child's stdin | `command.writeStdin(data)`: "delivered in the order they are called"; with the byte `offset` the request "is safe to resend" **[types]** | `process.stdin` (a `WritableStream`) **[types]** |
| Frames from the runner | the child's stdout | `command.logs()`, an async iterator of `{ stream, data }` **[types]** | `process.stdout` (a `ReadableStream`) **[types]** |
| End | kill the child | `command.kill()` / `closeStdin()` **[types]** | `process.kill()` **[types]** |
| Who connects | local process | the server, outbound HTTPS to Vercel's API | the server, outbound WebSocket to the user's Worker |

**Vercel specifics.**
- Each `writeStdin` is its own API request **[types]**. The driver queues frames and sends what has accumulated in one request at a time, so a burst of acks costs one round trip. The round-trip time is **[not verified]**: the manual check (§13) measures it, and a link slower than 1 s per round trip is reported as a finding before Phase C7 is merged.
- `logs()` yields text; the frames are UTF-8 JSON lines, so nothing binary crosses (workspace files are already base64 in frames). Whether `logs()` of a long-running command streams live or after buffering is **[not verified]** (the manual check).
- A dropped link (server restart, network) leaves the old `runner-link` command running with its stdin open. On every reconnect the driver kills the previous link command first (`kill`), then starts a new one; the runner resumes by `seq` as after a local restart.
- Rate limits: control-plane requests are limited to 1,000 a minute on Hobby and 10,000 on Pro **[docs]**. A busy link at one request per batch stays far below it; the driver backs off on 429 (the SDK retries rate-limited stdin writes itself **[types]**).

## 5. Vercel Sandbox in detail

### 5.1 Facts

| Area | Fact | Mark | Consequence |
|---|---|---|---|
| Model | A **sandbox** (named, configured) has **sessions** (each a running VM); `Sandbox.get({ name, resume })`, `getOrCreate`, `fork`, `list`, `delete` | [types] | One persistent sandbox per CodeHarden session |
| Process | `runCommand` with `cmd`, `args`, `cwd`, `env`, `sudo`, `detached`, `stdin`, `timeoutMs`; `Command.wait/kill/logs/writeStdin/closeStdin`; `openInteractive()` gives a PTY WebSocket URL and token | [types] | §4; `openInteractive` isn't used (node-pty runs in the runner) |
| Lifetime | Default 5 min; one session lasts at most **45 min on Hobby, 24 h on Pro and Enterprise**; `extendTimeout` up to the plan's maximum; "the limit resets every time a sandbox stops and resumes" | [docs] | §5.3 |
| Persistence | `persistent` sandboxes (the default) snapshot the filesystem on stop; a new session "boots from that snapshot"; memory and processes are not kept (an `onResume` hook exists to restart them); snapshots expire 30 days after last use by default; sandboxes that can't resume are removed after 14 days | [docs], [types] | The runner journal and the clone survive a stop; the runner is started again on resume |
| Snapshots | `sandbox.snapshot({ expiration })` stops the session; `Sandbox.create({ source: { type: "snapshot", snapshotId } })`; `keepLastSnapshots` 1–10; snapshot storage billed | [types], [docs] | The runner image is a snapshot (§5.4) |
| Images | Managed: `universal` (Ubuntu, "Node.js LTS (24), Python (3.14), coding agents"), `node:22/24/26`, `python:3.14`, `ubuntu` (26.04, sudo), `arch`; custom images from Vercel's registry (`vercel vcr build docker … --push`), `linux/amd64` only; ENTRYPOINT and CMD are not run | [docs], [types] | x64. The runner is started by a command, never by the image |
| Sizes | 2 GB memory per vCPU; max 4 vCPU on Hobby, 8 on Pro, 32 on Enterprise; disk 64 GB; drives (network volumes) up to 4 | [docs] | Default 2 vCPU / 4 GB, as Docker's |
| Users | Commands run as the image's default user, `sudo: true` for root; `createUser` makes isolated Linux users | [types] | The runner runs as the default user. A separate user for agent processes is a later hardening (remote-runners "Later") that `createUser` makes cheap |
| Network | `allow-all` by default; `deny-all`; domain allow-lists with wildcards and CIDR rules; changeable on a running session ("without restarting") | [docs], [types] | §9.3 |
| Injection | Per-domain `transform` rules add headers at Vercel's proxy: "The secrets never enter the sandbox"; TLS is terminated for those domains with "a unique, per-sandbox CA … added to the system certificates" | [docs] | §9.2. Each agent CLI must trust the system CA store: **[not verified]** (Node reads it only with `NODE_USE_SYSTEM_CA=1`) |
| Ports | Up to 15 ports per sandbox, each a public `https://<id>.vercel.run` URL; "anyone with the URL can reach the server"; `update({ ports })` changes them | [docs], [types] | §10.4 |
| Usage | `activeCpuUsageMs` and `networkTransfer` per session, "only reported once the VM is stopped"; cumulative `totalActiveCpuDurationMs`, `totalDurationMs`, `totalIngressBytes`, `totalEgressBytes` per sandbox; `vcpus`, `memory`, `region`, `expiresAt`, `stopReason` | [types] | §10 |
| Observability | CPU and memory charts in the dashboard; lifecycle webhooks `sandbox.session.started`, `.expiring`, `.stopped` (Pro and Enterprise); no usage or billing API found | [docs] | Webhooks need a public endpoint: not used. Live figures come from the runner (§10.2) |
| Auth | `{ token, teamId, projectId }`: an OIDC token (from `vercel env pull`, expires after 12 h) or an access token, which the docs name for "non-Vercel environments" | [docs], [types] | An access token, team id and project id, in the keychain (§9.1) |
| Pricing (iad1) | Hobby includes 5 active-CPU hours, 420 GB-hours of memory, 5,000 creations, 20 GB transfer a month and 15 GB of snapshots; past it, creation pauses (no charge). Pro: $0.128 per active-CPU hour, $0.0212 per GB-hour of memory, $0.60 per million creations, $0.08 per GB-month of snapshots, against the $20 monthly credit. "Time spent waiting for I/O … does not count toward Active CPU"; memory is billed while idle, per minute | [docs] | Idle sandboxes cost memory: stop them (§10.3) |
| Limits | 10 concurrent sandboxes on Hobby, 10,000 on Pro; vCPU allocation rate 20–40 a minute on Hobby, 150 rising to 5,000 on Pro | [docs] | Default cap 4 |
| Regions | 19 (`iad1` default, `sfo1`, `fra1`, `lhr1`, `hnd1`, `syd1`, …), with `failoverRegions` | [docs], [types] | A region setting; snapshots are per region |
| Env | `env` at create is stored on the sandbox and copied by `fork` | [types] | Never holds a secret |

**Corrected in C7** (the docs and the 5.0.0 types read again on 2026-11-28, and the live check; where they differ from the table above, these win):
- **A persistent sandbox resumes by itself** on the first call that needs a running session, `runCommand` included ("a persistent sandbox still auto-resumes on the first SDK call that needs a running session"; `stop()` and `update()` don't) **[types, docs]**. The driver checks the status first and refuses, so only the lifecycle's gated `resume` starts a paid run. **Changed by the review of C7:** a check before the call left a window (the `Sandbox` methods resume and retry on a stopped sandbox, `withResume`), so commands, files, extension and snapshots now go through `currentSession()`, whose methods fail on a stopped sandbox instead.
- **Changed by the review of C7, the link**: stdin is written as bytes, so a batch cut inside a UTF-8 character arrives whole; at most 64 MiB may wait before the link is ended and made again; a new link opens only once the previous one is confirmed gone (killed and exited, or unknown to the API), one open at a time per sandbox. **Create** stays within 100 s of its own (the generic deadline is 120 s); its name is booked before the provider is asked, and a create that fails or outlives its deadline is removed by that name (its run booked first) at once and again by the sweep whenever it shows up. A new sandbox gets the person's git name and email (`git config --global`), as upstream gives Docker containers.
- **What the runner image and the SDK pin** (review of C7): the on-demand SDK is an `npm ci --ignore-scripts` of a shipped lockfile (`drivers/vercel/sdk-lock.json`: `@vercel/sandbox@5.0.0` and its 47 dependencies, each with its integrity hash, none with an install script) in a folder of its own. **Changed by the final review:** the agent CLIs are pinned whole too: `drivers/vercel/agents-lock.json` (made with `npm install --package-lock-only --ignore-scripts` for exactly the versions in `VERCEL_RUNNER_PINS`) holds all 29 packages of their trees, the per-platform binaries included, each at an exact version with its registry URL and sha512 integrity; the image copies it to `/opt/codeharden-agents` and runs `npm ci` there (their install scripts stay on: Claude Code's and OpenCode's pick their platform binary), then links `claude`, `codex` and `opencode` into `/usr/local/bin`. The lockfile is part of the recipe's digest, and a test holds it to the pins. **Still floating, each with its reason:** the base image `vercel/sandbox/node:24` is taken by name (Vercel gives no content digest to pin, so a base update doesn't re-prepare); Google Chrome is the current stable (`playwright-core install --with-deps chrome`: Chrome's installer takes only the channel, and the runner launches the `chrome` channel, which is upstream's browser code; Playwright's own pinned Chromium would need that changed); the runner bundle's runtime dependencies follow upstream's Docker context (`npm install --omit=dev` of its `package.json`, which ships no lockfile; pinning them is upstream's to do for both images); the OS packages (build tools, git, Chrome's libraries) are Ubuntu's current, signed by its archive keys but not pinned to versions. A preparation runs as root with the network open, once per region and recipe.
- **Images.** The SDK's default is `universal` ("an Ubuntu-based image with Node.js 24, Bun, Python 3.14, coding agents"). Seen live: `universal` and `node:24` are both **Ubuntu 26.04, x86_64, user `ubuntu` (uid 1000, sudo), `HOME=/vercel`, Node 24.22.3, git 2.53**; neither has gcc, g++ or make; `node:24` has no python3 and no agent CLIs, `universal` has unpinned `claude`, `codex` and `opencode`. The runner snapshot is made from **`node:24`** and installs pinned versions itself. Disk 64 GB.
- **Regions and prices.** 19 regions **[docs]**, default `iad1`; the pricing page's regional table (read from its own data, page updated 2026-09-10) gives every region's active-CPU, memory and transfer rate; creations and snapshot storage are the same everywhere. All 19 are priced and offered.
- **Limits** **[docs]**: session up to 45 min (Hobby), 24 h (Pro, Enterprise), default timeout 5 min; vCPUs 1 or an even number, at most 4 / 8 / 32; 2 GB per vCPU; 10 / 10,000 concurrent; control plane 1,000 / 10,000 requests a minute; deletions 20 a second.
- **Memory is billed per minute while a sandbox runs, idle included** **[docs]**: the reason for the 5-minute stops.
- **Auth.** Two methods: OIDC (recommended on Vercel; from `vercel env pull`, 12 hours, one project) and access tokens, which the docs name for "External CI/CD" and "Non-Vercel hosting", with the team id and project id **[docs]**. A token can be scoped to "Full Account", "Team" or "Project" when made; whether Sandbox accepts a project-scoped one is **[not verified]**. The product asks for an access token, team id and project id; the live check used a 12-hour OIDC token (it works as the SDK's `token`).
- **Plan detection.** The SDK has no plan call. `GET /v2/teams/:id` returns `billing.plan` (read `pro` for the owner's team with the CLI's own sign-in). With the project's OIDC token the call was refused, so the product said "its plan couldn't be read" and kept Hobby's 45-minute cap: **a team-scoped access token is needed for the page to show the plan [not verified with one]**.
- **Network policy.** User-defined policies "deny traffic by default"; an exact name matches only itself, `*.example.com` doesn't match `example.com`; matching is on the TLS SNI name; "policy readback is sanitized and incomplete"; it can be replaced on a running session **[docs]**. Seen live: an unlisted host fails at **DNS** (`EAI_AGAIN`), a listed one answers.
- **Delete** takes `deleteOrphanSnapshots`; deleting a session's sandbox with it left the runner snapshot it was made from in place (seen live).
- **Tags**: 5 at most, a single tag filter on list; `codeharden.*` keys with dots are accepted (seen live).

**Corrected in C8** (the firewall docs, page updated 2026-09-16, and the 5.0.0 types read again on 2026-11-29, and C8's live check, §13; where they differ from the table above, these win):
- **Credential brokering** is a `transform` rule under an allowed domain in the record form of `allow` (`{ allow: { "<host>": [{ match, transform: [{ headers }] }] } }`) **[types]**. `match` takes `path`, `method`, `queryString` and `headers` matchers (`exact`, `startsWith`, RE2 `regex`); "only matching requests are transformed. A request that matches no rule still reaches the domain unchanged"; header names match in any case, values exactly **[docs]**, all seen live. The path matcher sees the path without its query.
- **TLS is terminated only for domains with such rules**; other allowed domains are matched on SNI and passed through **[docs]**. The per-sandbox CA is in `/usr/local/share/ca-certificates/vercel-proxy-ca.crt` and the system bundle, and **every command gets** `NODE_USE_SYSTEM_CA=1`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, `REQUESTS_CA_BUNDLE`, `NPM_CONFIG_CAFILE` pointing at `/etc/ssl/certs/ca-certificates.crt` (seen live; the docs list them). The earlier "[not verified] Node reads it only with `NODE_USE_SYSTEM_CA=1`" is answered: Vercel sets it.
- **A fronted `Host` header is refused** on a terminated domain: "Forbidden: request authority does not match SNI" (403, seen live). The rules pin `host` anyway, as the docs suggest.
- **A live update** is `Session.update({ networkPolicy })` (the running session only, `POST /v2/sandboxes/sessions/:id/network-policy`) or `Sandbox.update({ networkPolicy })` (applied to the session, then saved; "not atomic") **[types]**; neither resumes a stopped sandbox. It took 0.3–0.43 s to answer and 0.57–0.70 s until behaviour changed, in both directions (seen live).
- **Read-back**: the SDK replaces header values with `<redacted>` **[types]**; the raw API (`GET /v2/sandboxes/:name` and `/v2/sandboxes/sessions/:id`) returned the header's name but **neither the injected value nor the placeholder** the rule matches (seen live). The value is still stored at Vercel.

**Corrected in C9** (the "Expose a port", security, persistent-sandboxes and SDK reference pages, and the 5.0.0 types and code read again on 2026-11-29; no live run):
- **Ports** are given at create (`ports`, "Up to 15") or replaced on a sandbox with `update({ ports })`: "the full desired port list: any currently exposed port omitted from the array will be deregistered" **[types, docs]**. The SDK sends it as `PATCH /v2/sandboxes/:name` with `ports` alone (no network policy) and takes the answer's `routes` into the running session ("updates the current session's routes") **[types: `sandbox.js`, `api-client.js`]**. The docs state the 15-port limit for create only. `update` doesn't resume a stopped sandbox (§5 "Corrected in C7").
- **The address** is a route `{ url, subdomain, port }`; `domain(port)` gives `https://<subdomain>.vercel.run` and "throws if the port is not registered to a route" **[types]**. Routes belong to the current session (`Sandbox.routes` reads `currentSession().routes`, which throws without one); the sandbox's metadata has no port list **[types]**.
- **No access control**: "Anyone with the URL can reach the server, so only expose services you intend to share" ("Expose a port"); "Exposed ports are accessible via a public URL" (security). No page names a token, deployment protection or other provider-side check for port URLs **[docs]**, so `publicPorts.providerAuth` stays false.
- **WebSockets** pass ("WebSocket connections to a sandbox's public URL can close while the sandbox continues running"; clients should reconnect) **[docs]**. Traffic "counts toward Sandbox Data Transfer" **[docs]**.
- **[not verified]** (no page says, and no live run in C9): whether an address stays the same, or comes back, across a stop and a resume; whether the router reaches a port bound to the VM's loopback (the gate listens on all addresses, `0.0.0.0`, on Vercel); whether `update({ ports })` takes effect at once for the running session (the docs say it updates its routes); request size limits and the headers the router adds (`Host`, `X-Forwarded-*`); whether the edge keeps request URLs (with the one-time token) in logs.

### 5.2 How a session runs

1. **Place.** The wrapper checks the backend's status, the cap (§10.3) and the provider credential (§9); it makes a runner record (`backend: "vercel-sandbox"`) and calls `create` with: `name: ch-<install-short>-<record>`, `source` the version's snapshot, `persistent: true`, `resources.vcpus`, `region`, the run timeout, the network policy, `keepLastSnapshots: { count: 1 }`, and tags (5 at most **[types]**): `codeharden.install`, `codeharden.record`, `codeharden.session`, `codeharden.project`, `codeharden.version`. No `env` and no `source: git` (both would store a credential at Vercel).
2. **Start the runner.** `start(name, ["codeden-runner", "--home", "/vercel/sandbox/.codeharden", "--backend", "vercel-sandbox"])`, detached, with the built-in providers on (upstream's Docker backend passes `--no-builtin` because no credentials reach containers yet; C6 is what makes them usable here). The user's git name and email go into the sandbox's git config, as in Docker.
3. **Link and handshake.** As in upstream's `SandboxService.connect`: the hub gets a client over `openLink`, waits for `welcome` and the MCP proxy, and the session's `runnerId` is set. The runner is untrusted (remote-runners §8).
4. **Workspace.** `workspace.prepare` with `strategy: "clone"` and the brokered GitHub credential, unchanged.
5. **Turns, files, terminals, the browser, MCP**: all over the link, unchanged.

### 5.3 Lifetime caps, stops and resumes

- **Every run is extended** with `extendTimeout` while the session is active, up to the plan's cap; the remaining time shows in the session header.
- **At the cap** (45 min on Hobby, 24 h on Pro), Vercel stops the run **[docs]**. From ten minutes before it, the server rolls over at the first moment no turn is running: it stops the sandbox itself and resumes it at once, a new run with a fresh cap. A turn still running at the cap is cut off and resumed with "you were interrupted", the path a server restart uses today.
- **What a stop loses**: running processes (terminals, dev servers, the browser, an agent mid-turn). **What it keeps**: the disk (clone, runner journal, provider transcripts, checkpoints).
- **Resume.** `Sandbox.get({ name, resume: true })`, then start the runner again (step 2); the hub's client re-links and resumes by `seq`. A session waiting on a sandbox shows "Waking the sandbox…".
- **Hobby is a trial, not a daily driver.** 45-minute runs mean a restart at least that often; the Sandboxes page says so when the test reports a Hobby team (§13 verifies how the plan is detected; until then the page shows the run cap the user picks).
- **Would this block the design?** No: persistence keeps every session alive across caps; the cost is an interrupted turn per cap and restarted terminals.

### 5.4 The runner snapshot

"Prepare Vercel" on the Sandboxes page, also run on first use:
1. Create a builder sandbox from `vercel/sandbox/node:24` (or `universal`, which already carries Node 24 and agents **[docs]**; which one ships fewer surprises is checked in §13).
2. Upload the package's runner bundle (the same context upstream's Docker image uses: `runner.js`, `cli.js`, their chunks, a runtime `package.json`) with `writeFiles`; install build tools (`gcc`, `make`, `python3`) with `sudo`, then `npm install` so node-pty compiles; install git, Chromium and pinned versions of the agent CLIs (Claude Code, Codex, OpenCode).
3. `snapshot()`; record its id with the CodeHarden version, the region and a **digest of everything that went in** (the bundle, the prepare script, the pinned CLI versions) in `harden-sandboxes.json`, so any change to the recipe prepares again without anyone bumping a number. Delete the builder.
4. Keep one runner snapshot per region (`keepLastSnapshots: { count: 1, deleteEvicted: true }` on the builder **[types]**), with an expiration shorter than the provider's clean-up of unused sandboxes (14 days **[docs]**) and refreshed by use, so a quiet fortnight never leaves the next session without one: an expired snapshot simply prepares again.
5. Ownership: the snapshot's files belong to the builder's user, so git refuses them as "dubious ownership" for the session's user unless the sandbox's global git config lists the workspace as `safe.directory`; the runner sets it at start.

**Per session, not per snapshot**: the clone (upstream's `workspace.prepare`, under the brokered credential), then the project's setup command with **no GitHub credential** (the credential lives only for the clone's own git process), install scripts per §9.6 and the sandbox's egress policy. A failing setup in a restricted sandbox says which setting adds a host. Sandboxes are never reused across sessions; warm pools stay in "Later".

Nothing secret is in the builder: no env, no token, no key. The prepare log is shown live and kept in `<home>/logs/harden-sandboxes.log`, scrubbed.

## 6. Cloudflare, checked

`@cloudflare/sandbox` 1.0 is a rewrite: the package now holds only `Files`, `S3Mount` and `DirectoryBackup` helpers, and the application writes its own Durable Object that drives the container through the Workers runtime's `ctx.container` **[types, docs]**. The 0.x calls (`getSandbox`, `startProcess`, `exposePort`, `wsConnect`) are legacy.

### 6.1 Facts

| Area | Fact | Mark | Consequence |
|---|---|---|---|
| Process | `container.exec(cmd, { stdin: "pipe", stdout, stderr, pty, cwd, env, user })` returns `ExecProcess` with `stdin: WritableStream`, `stdout`/`stderr: ReadableStream`, `kill`, `resize`, `exitCode` | [types] | Full duplex: the link works |
| Where it runs | Only inside a Durable Object in the user's own Cloudflare account; there is no REST API to exec into a container from outside, and the SDK has no client mode | [docs] | **The fork would ship a Worker template the user deploys** (§6.2) |
| Outside access | The Worker accepts a WebSocket (`WebSocketPair`, `accept()`) and pipes it to a process's stdio; "Authenticate the caller in your Worker" | [docs] | The server dials out (no listener on the user's machine); the Worker URL is internet-facing |
| Handles | "Canceling the request does not stop the process"; a restarted Durable Object loses its exec handles, which can't be re-attached | [docs] | Fine for the runner-link pattern: each reconnect execs a new `runner-link`; the runner itself is the container's entrypoint, so it outlives handles |
| Lifetime | No fixed maximum, and no guarantee either; host restarts "on an irregular cadence"; `setInactivityTimeout` up to 6 h; code running inside "does not count" as activity, an accepted WebSocket does | [docs] | The open link keeps it awake; when the server is away it stops after the timeout |
| Disk | "All disk is ephemeral"; a stop or a host restart starts the next run on a fresh disk | [docs] | **The main difference from Vercel** (§6.3) |
| Snapshots | `snapshotContainer()` saves the writable root filesystem (not memory or processes), 30-day TTL refreshed on restore, free during the beta; `DirectoryBackup` writes a directory to R2 as tar+zstd | [types, docs] | Snapshot before every planned stop; R2 backups at checkpoints |
| Machine | `lite` to `standard-4` (4 vCPU, 12 GiB, 20 GB disk) or custom `{ vcpu, memoryMib, diskMb }` up to 20 GB disk; `linux/amd64`; images digest-pinned in Cloudflare's registry, 50 GB per account; processes have root's capabilities | [docs, types] | A Dockerfile like upstream's, plus Chromium and the CLIs; Node 24 and git shown in Cloudflare's own example, Chromium and node-pty **[not verified]** |
| Network | `enableInternet` defaults to **false**; `interceptOutboundHttp(s)` routes hosts to a Worker binding (HTTPS needs the container to trust Cloudflare's CA), up to 128 entries | [docs, types] | Allow-lists and credential injection are possible in the Worker |
| Inbound | Previews are routes the Worker serves (`/previews/<name>/…` on workers.dev, or a wildcard on the user's own domain); no auth by default | [docs] | The token gate (§10.4) lives in the Worker |
| Auth | Deploy with `wrangler` and a token with Workers Scripts edit (exact scopes for Containers **[not verified]**); the server to the Worker: a shared secret (a Worker secret), optionally behind a Cloudflare Access service token (WebSocket support **[not verified]**) | [docs] | §6.2 |
| Pricing | Workers Paid ($5 a month) required. Per month 375 vCPU-minutes, 25 GiB-hours of memory, 200 GB-hours of disk and 1 TB of egress (North America, Europe) included; then $0.000020 per vCPU-second (active only), $0.0000025 per GiB-second and $0.00000007 per GB-second (provisioned), $0.025 per GB egress; billing stops when the instance sleeps; an accepted WebSocket bills Durable Object duration (about $0.006 an hour) | [docs] | Comparable to Vercel; idle sandboxes stop by themselves |
| Metrics | GraphQL `containersMetricsAdaptiveGroups` and `containersUsageAdaptiveGroups` (CPU time, memory, CPU utilisation, disk, rx/tx bytes, per instance and label); logs through Workers observability, 7-day retention | [docs] | `usage.*` can be `live`; the cost figure is computed, as for Vercel |
| Limits, placement | 15,000 vCPU per account by default; no instance count limit stated; Cloudflare picks the location; the `durable_object` policy and snapshots are in public beta | [docs] | No region setting; beta risk noted |
| Listing | Containers REST API lists instances by name prefix with a "Containers Read" token; up to 10 labels per start | [docs] | The sweep uses it |

### 6.2 The link and the Worker: **Needs the owner's decision**

The link itself works: `exec` gives a full-duplex channel. What it needs is an endpoint the server can reach, and on Cloudflare that is a Worker the user deploys, which can start and stop sandboxes and open a link to the runner (which is full control of that sandbox). No listener or dial-out is added without the owner's decision (DESIGN §15.2), so the options are set out here:

| Option | How | Exposure |
|---|---|---|
| **A. A Worker template, shared secret** | The fork ships the Worker and Durable Object (`scripts/harden/cloudflare-worker/`); the user deploys it with `wrangler` to their account; the server dials `wss://<worker>/link/<name>` and calls `POST /sandboxes/<name>/{start,stop,snapshot}` with a per-install secret (keychain on the server, a Worker secret on Cloudflare) | An internet-facing URL whose secret controls the user's sandboxes, though not this computer |
| B. A, behind Cloudflare Access | A plus a service token checked by Cloudflare before the Worker runs | Smaller: two secrets, one enforced by Cloudflare. Needs §13's check that Access passes WebSockets |
| C. `wrangler containers ssh --stdio` as the link | The user's own Cloudflare login and an SSH key; no link endpoint of the fork's own | Still needs a Worker to start containers; "an active SSH connection alone will not keep a Container alive" **[docs]** |
| D. No Cloudflare backend | Vercel only | None |

**Recommendation: B if §13 shows Access works with WebSockets, else A, and only after the owner agrees; otherwise D.** Nothing else in this plan depends on it: C11 is the last phase.

### 6.3 What differs from Vercel, and whether it blocks

- **Ephemeral disk.** A stop or a host restart loses the clone, the journal and provider transcripts unless they were saved.
  - **Planned stop:** the runner is stopped first (the server holds its acks until then), then the container is snapshotted, so the snapshot holds the journal exactly as far as the server has seen it; the run that resumes from it continues the same journal (`stopKeeps: "nothing"`, `snapshots: true`).
  - **Checkpoint backups** (`DirectoryBackup` to R2) hold the clone and the provider transcripts, **never the runner's own state folder** (journal, sequence counter, lock).
  - **Unplanned host restart:** the run starts from the newest snapshot or backup. Wherever the restore could rewind the journal (it is older than the server's last acknowledged sequence for that runner, or it came from a backup), the runner is started on a **fresh state folder**: it reports a new journal id, which the driver records on the runner record and on the session's `runnerId` before the session is routed to it (upstream §8's rule for backends that assign ids). The server never sees a rewound sequence under an id it already acknowledged, so no new event is dropped as a repeat.
  - **Work since the last backup is lost** in that case, and the session says so. With the branch pushed (handoff, PR) nothing committed is lost.
- **No guaranteed runtime** and **beta** scheduling and snapshots.
- **Not a blocker**: the whole-runner design fits, at the price of the Worker (§6.2), Workers Paid and the weaker continuity above. The capabilities say so, and the picker shows "Disk is not kept when the sandbox stops; CodeHarden saves it at checkpoints".

## 7. Settings › Sandboxes

A new entry in Settings' section list (`apps/web/src/routes/settings.tsx`, one `CALL_SITES` line like the dev preview limits), rendering `apps/web/src/components/harden/sandboxes/page.tsx`. Settings that aren't secret live in `<home>/harden-sandboxes.json` (mode 0600, written only by `PUT /api/harden/sandboxes/settings`); secrets live only in the OS keychain (`SecretStore`, new `SecretKey` values spread from a fork list: one call site). Neither ever reaches an event, a log, a settings response or the runner.

```text
Settings › Sandboxes
┌───────────────────────────────────────────────────────────────────────────┐
│ Where new sessions run by default   [ This computer ▾ ]                     │
├───────────────────────────────────────────────────────────────────────────┤
│ Docker                                    ● Available (Engine 29.6)  [On ]  │
│   Size 2 vCPU · 4 GB   Cap 4   Stop after 30 min idle                       │
├───────────────────────────────────────────────────────────────────────────┤
│ Vercel Sandbox                            ● Connected · team "…"     [On ]  │
│   Access token  ●●●●●●●●  [Replace] [Remove]   Team ID [....] Project [....] │
│   [Test connection]  ✓ Reached Vercel · runs up to 24 h · 10,000 sandboxes  │
│   Region [iad1 ▾]  Size [2 vCPU · 4 GB ▾]  Run cap [24 h ▾]  Cap [4]        │
│   Stop after [15] min idle   Network [Restricted ▾]   Extra hosts [...]   │
│   Runner snapshot  0.7.12 · iad1 · 2.1 GB  [Prepare again]                  │
│   Provider sign-in for sandboxes                                            │
│     Claude Code  [API key ▾] ●●●● [Test]   Codex [API key ▾] ●●●● [Test]    │
│     Key delivery [Over the link ▾]  (At Vercel's proxy: needs your OK)      │
│   Public preview URLs  [Off]                                                │
├───────────────────────────────────────────────────────────────────────────┤
│ Cloudflare                                ○ Needs a decision (see docs)     │
├───────────────────────────────────────────────────────────────────────────┤
│ Live sandboxes                                         This month ≈ $1.84   │
│  Backend  Session              State     Age    Run left  CPU  Mem   Cost   │
│  Vercel   Fix login redirect   running   2 h    21 h 40m  12%  1.1G  $0.31  │
│  Vercel   Add CSV export       stopped   1 d    —         —    —     $0.12  │
│  Docker   Refactor parser      running   20 m   —         4%   0.6G  —      │
│                                    [Open] [Stop] [Delete…] per row          │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Per backend**: on/off; credentials with Replace and Remove (the value is never shown back, only "set"); **Test connection** (`driver.test()`: signed in, reachable, the plan's run cap and concurrency where the API says; no sandbox made, nothing billed); region, size, run cap, concurrency cap, idle timeout; network policy; "Prepare" (the snapshot or image) with its progress and size; provider sign-in for sandboxes (§9); public preview URLs (§10.4). Changes apply to new sandboxes; the network policy also to running ones when the capability says `allow-list-live`.
- **Default backend** for new sessions, overridable per project (upstream's `execution.backend` setting, whose choices gain the cloud ids) and per session (the picker).
- **Live sandboxes**: every sandbox of this install on every backend (upstream's Docker `list` plus each driver's), with session, state, age, time left in the run, live CPU and memory (§10.2), cost so far, and **Open** (the session), **Stop** (keeps the disk), **Delete…** (upstream's archive rule: the unpushed-work check, and "Delete anyway" says what is lost). Orphans (no live session) are marked and offered for deletion.
- **Who may change it.** Credentials, turning a backend on and public preview URLs are this computer only (like Network access, §15.1): a remote device sees them and can stop sandboxes.

**Built in C2.** The page is `apps/web/src/components/harden/sandboxes/` (loaded on demand from `section.tsx`, one entry in `settings.tsx`), over `/api/harden/sandboxes/{settings,settings/credentials/:key,status,test,sandboxes,sandboxes/:name/{stop,delete}}` (`apps/server/src/harden/sandboxes/routes.ts`, `page-settings.ts`, `page-live.ts`). The shapes are `packages/contracts/src/harden-sandboxes-settings.ts` (the file `<home>/harden-sandboxes.json`: `CloudBackendSettings` per backend, per-project network and install-script overrides, the server's snapshots; plain-hostname validation, at most 64) and `harden-sandboxes-api.ts`. Where it differs from the text above:
- Another device may make any setting stricter but may not loosen one: turning a backend on, opening a backend's or a project's network, adding a host, or turning a project's install scripts on is this computer only, as are credentials (`access.ts`). Public preview URLs come with C9.
- Backend credentials are keychain keys spread into upstream's `SecretKey` (`HARDEN_SANDBOX_SECRET_KEYS`); upstream's own `/api/secrets` refuses and hides them (two lines in `routes/system.ts`), so only the page's route, on this computer, sets one. Values are never returned, logged or written to the file (tested).
- A backend's state is `off`, `not_set_up`, `available`, `signed_out` or `failed`; one that is on and set up is checked once before it is shown, and the check is kept with its time until a test, a credential or a setting changes. An off or not-set-up backend is refused for new sessions without asking its provider (`turned_off`, `not_configured`).
- Docker's row shows upstream's detect, its fixed 2 vCPU · 4 GB and "Not available" for the network; it has no switch of its own (upstream has none).
- Per-project overrides are a "Per project" section of this page rather than the project page.
- Delete follows upstream's release when the sandbox has a session (archived ones included); one without a session can't be checked, so it is kept unless forced.

## 8. The picker

### 8.1 Where and what

A **"Runs on"** dropdown in the composer's footer next to the model and permission pickers, in the new-session draft and in a running session (`apps/web/src/components/harden/sandboxes/runs-on-picker.tsx`, one line in `composer/session-options.tsx`).

```text
  [ Sonnet ▾ ]  [ Auto ▾ ]  [ ☁ Vercel · iad1 ▾ ]                    [ Send ]
                            ┌────────────────────────────────────────────┐
                            │ Where this session runs                     │
                            │ ✓ This computer                             │
                            │   Docker               2 vCPU · 4 GB        │
                            │   Vercel Sandbox       iad1 · 2 vCPU        │
                            │     ≈ $0.21 an hour while working           │
                            │   Cloudflare           Off · Settings ›     │
                            │ ─────────────────────────────────────────── │
                            │ Your personal agent settings (user memory,  │
                            │ skills, MCP servers) don't come along.      │
                            └────────────────────────────────────────────┘
```

- **Options** come from `GET /api/harden/sandboxes/placements?projectId=` (`HardenPlacement[]`: id, label, available, reason, fix, capabilities, an hourly estimate). An unavailable one is listed, disabled, with the reason: "Docker isn't running", "Vercel: not set up · Settings ›", "Needs a GitHub project: sandboxes clone from GitHub", "Codex has no sign-in for sandboxes yet · Settings ›", "Cap reached (4 running); it will wait for one to stop" (selectable: the start is queued, §10.3).
- **New session**: the choice goes with the start as `hardenPlacement` and sets the session's sandbox before the workspace is made (upstream's placement order). Default: the project's `execution.backend`, else the Sandboxes page default.
- **Orchestrator and PM chats**: the picker shows "This computer", disabled, with "The orchestrator and PMs run on this computer" (upstream §15). Factory and automation sessions follow the project's backend (§12).

**Built in C3.** The picker is `apps/web/src/components/harden/sandboxes/runs-on-picker.tsx` (one line each in `draft-options.tsx` and `session-options.tsx`) over `GET /api/harden/sandboxes/placements` and `GET /api/harden/sandboxes/sessions/:id` (`placement-routes.ts`, `placements.ts`, `session-place.ts`). Where it differs from the text above:
- Every cloud backend the server drives is listed, an off one disabled with its fix; the fix is a link when it is on a page of the app (`fixPage`). The `cap_reached` note is in the contract and the UI, and the server reports it from C4; `needs_credentials` gets its link with C6.
- A start's `hardenPlacement` is checked by the server (`hardenStartPlacement`, three lines in `session-service.ts`) and kept per session in `<home>/harden-session-placements.json`, which the wrapper applies in `wants` and `place`; the default is the project's backend when it isn't this computer, else the Sandboxes page's.
- The header chip is `sandbox-chip.tsx` (one line in `thread-header.tsx`).

### 8.2 A running session

The picker shows where it runs, the run time left and the cost so far. Choosing another place opens:

```text
  Move "Fix login redirect" to Vercel Sandbox?
  ( ) Use Vercel for my next sessions only            ← default
  ( ) Continue on Vercel now: push codeden/fix-login, start a new session there
      with a summary of this one, and keep this one read-only.
      Lost: this chat's live context (the new one gets a summary), open
      terminals and the browser tab. Kept: every commit, the branch, this
      transcript.
                                               [Cancel] [Continue]
```

### 8.3 What switching means: the decision

| Option | How | What is lost |
|---|---|---|
| **A. Next session only** (default) | Changes the project's default | Nothing |
| **B. Handoff** (recommended for "now") | Push the branch with the brokered credential (with the archive check's view of what isn't committed: uncommitted files are committed to the branch as a `wip:` commit first, after asking); start a new session on the target with the branch and a brief (summary, open todo list, last user message); the old one becomes read-only and its sandbox is released by the archive rule | The provider's own conversation context (replaced by the brief), terminals, the browser, the dev preview. Checkpoints stay in the old session |
| C. True move | B, plus copying the provider transcript over the link (Claude's session file, Codex's rollout) and resuming it at the new cwd | Nothing visible, but transcripts encode the old cwd and provider home; fragile across providers and versions. Upstream's `agent-execution.md` §7 says sessions don't move; `sessionStore` is the later option there |

**Recommendation: A by default, B as "Continue on …", C not planned.** Decided by the owner (§14 question 5): A by default plus B; no true move.

**Built in C10** (the full list is "Built in C10" in the phases file): "Continue this session on …" in a running agent session's picker, under "Where new sessions start", lists every other place with the server's reason when one can't be used; a dialog says what happens and what is lost (the text above), waits for a running turn, and asks about uncommitted changes only when the clone has them. Every check the target's start makes runs before anything changes; then the old sandbox is woken through the gate, the `wip:` commit (if asked), the push (from a sandbox only through the push rule and `harden.git.push`), upstream's handoff brief with the fork's head (redacted), and a new session on the target with a branch of its own from the pushed one, targeting the old base branch. Only once it runs is the old session archived by upstream's rule (a clone with work nowhere else is kept) and held read-only by the fork (`<home>/harden-handoffs.json`; a message or an answer to it is refused with its link). A failed push or start leaves it usable. The orchestrator and PMs can't be handed over; a project not on GitHub stays on this computer.

## 9. Credentials and security

### 9.1 The backends' own

- **Vercel**: an access token, the team id and the project id, entered on the Sandboxes page, kept in the keychain (`harden.vercel.token`; the ids are not secret but stay beside it). Recommended: a dedicated Vercel project for CodeHarden's sandboxes, so the token's reach and the bill are easy to read. Whether a token can be limited to one project or to Sandbox alone is **[not verified]** (the docs say the token needs "access to the team"). **Built in C7:** three keychain keys, `harden.vercel.token`, `harden.vercel.team-id` and `harden.vercel.project-id`; the page's help says where each comes from and recommends a team-scoped token with an expiry (a project-scoped one may work for sandboxes but can't read the plan). The SDK is installed into `<home>/deps` on first use and pinned (5.0.0).
- The token is used only by the server's driver, for Vercel's API. It is never sent to a runner, put in a sandbox's env, a command's arguments, a snapshot, a log or an event; the driver's errors are scrubbed of it. `@vercel/sandbox` is installed on demand into `<home>/deps` and pinned (upstream's rule for heavy SDKs), so `npx codeharden` stays lean.

### 9.2 Provider credentials in sandboxes (upstream's 4b, which the fork builds for its backends)

Upstream's 4b waits on `agent-execution.md` (per-session provider homes and a login broker). The fork builds only **hand-over mode 1** of that proposal, environment credentials, which needs no broker and no files:

| Provider | Credential for sandboxes | Where it lives |
|---|---|---|
| Claude Code | **Default: the user's subscription token, `CLAUDE_CODE_OAUTH_TOKEN`**, when one is available (below). Alternative, and the default when none is: `ANTHROPIC_API_KEY` | keychain |
| Codex | `CODEX_API_KEY` / `OPENAI_API_KEY` | keychain |
| OpenCode | provider keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …) | keychain |
| Cursor, Gemini CLI | `CURSOR_API_KEY`, `GEMINI_API_KEY` | keychain |

**Claude's default (decided by the owner, 2026-11-28): the subscription token if there is one, an API key otherwise.** What "available" means, checked in this order by the Sandboxes page's provider row (C6), first match wins:
1. **A token CodeHarden already holds** for sandboxes in the keychain (`harden.claude.oauth-token`).
2. **A `CLAUDE_CODE_OAUTH_TOKEN` in the environment CodeHarden's server started with** (the user set one for their own CLI). The page shows "Found in your environment: use it for sandboxes?", and copies it to the keychain only after a yes, so a later change to the shell profile doesn't silently change what sandboxes use.
3. **The user's Claude Code is signed in with a subscription** (`claude auth status` on this computer reports a Pro, Max, Team or Enterprise login), but no token exists yet. The page offers **"Create a sandbox token from your subscription"**: it opens a CodeHarden terminal running `claude setup-token`, the user approves once in the browser, and the printed token goes straight into the keychain, never into a transcript or a log. The user's own login is not copied: its refresh token rotates, and a copy that refreshes in a sandbox would sign the user's own CLI out (`agent-execution.md` §5.2). The one-year token is separate and inference-only.
4. **None of these**: the default is an API key, entered on the page.

The page always offers the other choice, and the token's age is shown with a reminder a month before it expires. Known limits of the token, from `agent-execution.md` §5.1: claude.ai MCP connectors aren't available with it, and plan-usage readings may be missing; the usage ledger then records the session's tokens without a plan figure.

- **Delivery (default): over the link into runner memory** (`harden.credentials`, a runner command whose payload is never journaled or logged), added to each provider process's env by the runner. Never in an image, a snapshot, create-time env, a command's arguments or a log. A provider with no credential for sandboxes is unavailable in the picker, with the reason.
- **Delivery (opt-in, Vercel): injection at Vercel's proxy.** The sandbox gets a placeholder (`ANTHROPIC_API_KEY=ch-placeholder`), and the network policy has a rule for the provider's API host that sets the real header (`x-api-key` for `api.anthropic.com`, `authorization` for `api.openai.com`). "The secrets never enter the sandbox, so code running inside it cannot exfiltrate them" **[docs]**. The cost: the key is stored in the sandbox's policy at Vercel, readable through the API by anyone with the team token **[not verified]** whether list results return header values or names only; and each CLI must trust the per-sandbox CA **[not verified]**. **Needs the owner's decision** (§14, question 2).
- **Subscription logins** (a copied Codex `auth.json`, Claude's `.credentials.json`) are not offered: they need upstream's broker with write-back (rotating refresh tokens). `CLAUDE_CODE_OAUTH_TOKEN` is the user's own one-year, inference-only token, which `agent-execution.md` also lists as mode 1.
- **What an agent can still do**: read its own provider's env credential (as locally). With injection it holds only the placeholder.
- **Docker** can use the same delivery (it is backend-neutral), which lifts upstream's `credentialFree` refusal for Docker too; that is the piece most worth offering upstream (§11).

**Built in C6** (the full list is "Built in C6" in the phases file):
- **"Available" is only what a person stored for sandboxes** on the Sandboxes page (step 1 above). Steps 2 and 3 were changed by the owner's brief for C6: the server never reads `CLAUDE_CODE_OAUTH_TOKEN` from its own environment, never runs `claude auth status` or `claude setup-token`, and never captures a terminal's output. "Make one…" opens an ephemeral terminal of the app on this computer that runs `claude setup-token` only when the person asks; they approve in the browser, copy the token and paste it into **Set…**; the terminal is killed (and its output gone) when the dialog closes.
- **The table** is `HARDEN_PROVIDER_SIGN_IN` (`packages/contracts/src/harden-sandboxes-sign-in.ts`): per provider its options in order of preference (Claude Code: subscription token, then Anthropic API key; Codex: an API key given as `CODEX_API_KEY` and `OPENAI_API_KEY`; OpenCode: an Anthropic or an OpenAI key; Cursor, Gemini CLI: their keys), each a keychain key (`harden.<provider>.<option>`, spread into `SecretKey` through `HARDEN_SANDBOX_SECRET_KEYS`, so upstream's `/api/secrets` refuses them), and the CLI's version and status commands for the test. A provider uses its first stored option, or only the one a person chose. `<home>/harden-sandbox-sign-in.json` (0600) holds which option and when each was stored (the expiry reminder: a token lasts 365 days, flagged 30 before), never a value; whether a provider may start is decided from it without asking the keychain.
- **Delivery.** `harden.credentials` is sent from a hook in upstream's `RunnerClient` (`harden?.handshake`, awaited after every handshake, before `runner.configure` and `onReady`), so every link (a start, reattach, a wake, a forced resume, a rollover, the clone check, a dropped link's reconnect) carries it before anything can start a session; `relink` and the start also wait for it. It carries the session's own provider's credential only, replacing what the runner held (nothing once removed), and goes only to a record that is a sandbox of this install made for a session (the server's record, its backend's `list` naming it for that session); never the home runner (no hooks), never a record without a sandbox name or session. The runner keeps it in a map in memory and merges it into that provider's `SessionOptions.env` in `session-host.ts` (every adapter applies `env` to its own process; Claude's `claudeEnv` merges explicitly and passes no `--bare`); `process.env`, terminals, setup commands and dev previews never see it.
- **Availability** is `ProviderSignIn.refusal`: credential-free providers always; a provider in the table only with a stored credential (`needs_credentials`, reason and the link to the page); one the table doesn't know keeps upstream's rule (Docker) or is refused when the home runner says it needs a sign-in (cloud). Checked by the picker, a start (`hardenStartPlacement`, before anything is made), `assertStartable` and `place` (Docker through the wrapper, which then passes upstream a provider marked credential-free). Every resume still passes `CloudSandboxes.admit`.
- **The test** (`POST …/sign-in/:provider/test`) makes a throwaway sandbox (through the gate on a cloud backend), sends it the credential, runs `harden.signIn.check` (the runner looks the commands up in its own copy of the table; the server sends only the provider's name; the keyed Fake is scripted), removes it and books its run.
- **Removing** stops it being sent on the next link; the page names the running sandboxes that hold it in memory and offers **Stop sandboxes using it** (the page's own Stop).

**Built in C8** (keys at the proxy; the owner's decision, §14.2):
- **"Key delivery" per provider** on the sign-in section, shown where a backend has `credentialInjection` (Vercel): "Over the link" (the default, C6's delivery) or "At the provider's proxy". It is offered only for an option in `HARDEN_PROXY_KEYS` (`packages/contracts/src/harden-sandboxes-proxy.ts`) that the live check confirmed; an unconfirmed one shows "not confirmed yet", disabled. Confirmed on 2026-11-29 (§13): Claude Code's Anthropic key, Codex's OpenAI key, OpenCode's Anthropic and OpenAI keys. A subscription token is never injected; Cursor's and Gemini's keys go over the link (not checked). The choice is `delivery` in `<home>/harden-sandbox-sign-in.json` (a file from before reads as "link"); switching it, storing a new key or choosing another option is this computer only and applies at once (`PUT …/sign-in/:provider/delivery`, `injection/apply.ts`): a linked sandbox gets its delivery again, a stopped one's saved policy loses any key rule.
- **How**: on every link the server writes the sandbox's whole policy from its own copy (the base allow-list from the page's settings, never read back) with `Sandbox.update` (saved), and when the key is injected, one rule per API host: on `x-api-key` (Anthropic) or `authorization: Bearer …` (OpenAI) equal to a fresh placeholder, set the real key and pin `host`. The runner gets the placeholder in the key's variables plus `NODE_USE_SYSTEM_CA=1`, `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE` set to the system bundle (Claude Code and OpenCode are native binaries that trust the CA through the last two; Codex reads the system store). A new link means a new placeholder, so an old one is worthless.
- **The page says what it means**: the sandbox holds only a placeholder, and the key is stored in the sandbox's network policy at Vercel while the sandbox exists; Vercel's API doesn't return it (§5 "Corrected in C8"), but anyone who can change the team's sandboxes' policies is trusted with it.
- **Taking it off** (delivery back over the link, the key removed, the option changed) writes the policy without the rule and checks by behaviour that it is gone: a request from inside the sandbox to `GET /v1/models` with the old placeholder must get 401; otherwise it is tried again, then the sandbox is stopped.

**Changed by the final review** (C8's keys):
- **What the live check showed, said as far as it goes.** For OpenAI's API the answer named the swapped (fake) key, so the swap was seen (`HardenProxyKeySpec.swapSeen`). For Anthropic's it wasn't: "invalid x-api-key" is also what a placeholder that was never swapped gets, so the check showed that the CLI trusts the proxy's CA and that its requests go through the proxy. The page says "Confirmed that requests go through the proxy; the swap itself is confirmed on your first real turn, and shown here then." The lifecycle's minute tick records that confirmation (`lifecycle-swap.ts`): a session in a sandbox holding only the placeholder whose turn reported the model's output tokens after the key's rule was laid shows the proxy put the key in; it is recorded once per stored key (`swapSeenAt` in the sign-in file, reset when the key is stored again), noted in the session's timeline, and shown on the page.
- **An agent can't read a key at the proxy, but it can use it**: any request from the sandbox to that API gets the key while the sandbox exists. The page says so.

### 9.3 Network policy

- **Default: restricted**, on every backend whose `networkPolicy` capability isn't `none` (Vercel; Cloudflare through the Worker's intercepts). The allow-list is exact hostnames, no wildcards (an entry that matches more than it says is a hole nobody chose):
  - GitHub's hosts: `github.com`, `api.github.com`, `codeload.github.com`, `uploads.github.com`, `objects.githubusercontent.com`, `raw.githubusercontent.com`, `release-assets.githubusercontent.com`;
  - public package registries: npm, Yarn, JSR and `nodejs.org` (node-gyp headers), PyPI, crates.io and `static.rust-lang.org`, the Go proxy and sum database, RubyGems, Maven Central and Gradle, and the image's own OS package archive;
  - each enabled provider's API host (`api.anthropic.com`, `api.openai.com`, …), from the provider's capabilities, never from a list in the UI code;
  - the user's own hosts (at most 64, validated as plain hostnames; an invalid entry stops the sandbox from starting with a message that names it, rather than being dropped).
- **"Open internet"** is a switch per backend and per project, shown in the picker's tooltip ("Web access: GitHub and package registries only"). The runner image's preparation runs open (it installs from the OS archive and npm); sessions don't.
- **Agents are told.** A session in a restricted sandbox gets one line in its system prompt: requests to other hosts fail, and it should say which host it needs instead of retrying. A failing setup command adds which setting adds a host.
- **Docker** reports `networkPolicy: "none"` until upstream's allow-list hardening exists, so the Sandboxes page says "Not available on Docker" instead of pretending.
- **Built in C8: live changes.** On a backend with `allow-list-live`, saving a changed network (a backend's mode or extra hosts, a project's override) writes each of that backend's (or project's) sandboxes' policy at once: a running one's session and saved configuration, a stopped one's saved configuration only (it isn't woken). The page says what it did ("Applied to 1 running sandbox now"). A change that makes a running sandbox stricter and can't be applied after three tries stops it; a wider one that fails is reported. Saving stays this computer only for anything that widens (`access.ts`, unchanged).
- **The link is unaffected**: it goes through Vercel's API (or the Worker), not the sandbox's network. Private ranges are never needed from a sandbox.
- **What it bounds**: where data can go, not whether it can. GitHub is on the list, so a run taken over by its input can still read the repository; the token's reach and branch protection bound what it can push (§9.5).
- **What it does not prevent** (corrected after the review of C7; read against Vercel's firewall docs and C8's live check):
  - **Uploads to the allowed hosts.** Each allowed host accepts writes from anyone holding a credential for it: `github.com` and `api.github.com` (a push to any repository, a gist, an issue) and `uploads.github.com` (release assets) with any GitHub token the agent has or is handed in what it reads; `registry.npmjs.org`, `crates.io` and `rubygems.org` with a publish token; a provider's API with any key. The list stops a connection to an unlisted host; it doesn't stop data going out through a listed one.
  - **Domain fronting.** Vercel matches HTTPS by the TLS server name only and, for a host without a rule, never sees the `Host` header inside the connection, so a client can name an allowed host in the handshake and another site behind the same front in `Host` ("domain fronting", in Vercel's own docs). Whether the CDNs behind the allowed hosts still honour such a request is **[not verified]**. On a host that has a rule the proxy terminates TLS and refuses a mismatched `Host` (403 "request authority does not match SNI", seen in C8's live check), so github.com during a git operation and a provider's API with its key at the proxy are covered.
  - **What would close it**: a rule (pinning `Host`, or answering 403 to `PUT`/`POST`/`PATCH`/`DELETE` on the registries) on every allowed host. That terminates TLS for all of them with the per-sandbox CA; curl, git, Node and the three agent CLIs trust it (§13), but Java's own trust store (Maven, Gradle) and other toolchains with bundled roots would fail until the CA is added there, so it isn't the default. It needs a check per toolchain first.
  - **Not verified either**: whether a lookup of an unlisted name leaves Vercel's resolver (the live check saw `EAI_AGAIN`), and whether the proxy dials the client's chosen IP behind an allowed name.

### 9.4 Security rules that hold

- **The 127.0.0.1 rule is unchanged.** The server opens no listener for sandboxes; it makes outbound HTTPS calls to Vercel's API (and, if the owner chooses it, an outbound WebSocket to their own Worker, §6.2). The runner, its MCP proxy and `/mcp` stay loopback-only; MCP crosses the link as upstream built it.
- **The install token and the server's secrets never enter a sandbox**, and neither do the backends' own tokens (§9.1).
- **Provider credentials** reach a sandbox only over the link into runner memory, or not at all (injection, §9.2): never in an image, a snapshot, create-time env, a command's arguments or a log. Persistent sandboxes snapshot the disk on every stop, so nothing secret may ever be written to the sandbox's disk by CodeHarden; what an agent writes there is kept until the sandbox is deleted (with its snapshots).
- **Agents get no GitHub token** (brokered per operation, upstream §9.2). `source: { type: "git", username, password }` at create is never used.
- **Sandbox runners are untrusted** (upstream §8): routing checks on events, ptys, browser streams and MCP tokens apply unchanged.
- **Nothing is public by default.** Port URLs are opened only for an opted-in preview behind the token gate (§10.4).
- **Who can change it.** Backend credentials, turning a backend on, injection and public URLs are this computer only, and no agent or MCP tool can set them (as the dev preview and Secure Foundation rules in `AGENTS.md`).
- **Errors and logs** from drivers are scrubbed of tokens and keys; a test greps logs, events, the journal and the settings file in every phase that touches them.

**What stays open** (said plainly, in the same words on the Sandboxes page under "What sandboxes don't protect against", `limits-section.tsx`, and in `docs/sandboxes.md`; restated after the final review):
- **The GitHub token during a push works for any ref of the repository.** The runner and the agent are the same user in the sandbox (with `sudo`). On Vercel the sandbox holds only a placeholder, but while a push's rule is live (from just before the push starts until it ends, at most its window, §9.5) that placeholder works for any `git-receive-pack` of the repository, and the ref updates are in the request's body, which no rule can see: an agent that reads it from the push's git process can update any branch or tag GitHub doesn't protect, and it can start a push itself (`create_pull_request`). The app detects it (the refs are read before and after; a security notice holds the session) but doesn't prevent it: **rulesets on every branch and tag are the boundary**, and a narrower token is what would close it (§9.5, "Later"). On a backend without injection (Docker) the brokered token itself is in the push's git process while it runs. A clone's or fetch's rule allows reads of the repository only, but stays live until the project's setup commands end.
- **A key at the proxy is usable, though not readable,** for any request to that API from the sandbox while the sandbox exists, and it is stored in the sandbox's saved policy at Vercel until the sandbox is deleted or delivery goes back over the link; anyone with the team's access is trusted with it. A sandbox whose session row is gone is skipped by a delivery switch and keeps its stored rule until it is deleted.
- **Where the proxy sends a request isn't verified.** Whether Vercel's proxy validates the upstream certificate and resolves the SNI name itself, or forwards to the IP the sandbox chose (`curl --resolve api.openai.com:443:<elsewhere>`), is unchecked; if it forwards without validating, an injected key or token goes to whoever answers there. The live checklist (`docs/sandboxes.md`, "Checking a new backend yourself") tests it.
- **A removal is confirmed by behaviour inside the sandbox**, where an agent with `sudo` could forge the probe's 401 (by replacing `node` or `env`). Only the write itself and a stop really bound a rule: a git operation's rule is session-only, so it never outlives the run; every link rewrites the whole policy; a sandbox whose removal can't be confirmed must stop, and is stopped again every minute until its provider reports it stopped (§9.5).
- **Data leaving through allowed hosts.** The restricted network narrows where connections go, not what is sent through the hosts it allows (§9.3, "What it does not prevent").
- **Anyone with access to the provider's team or project is inside the boundary.** They can run commands in these sandboxes (and so read the code, the provider credentials in runner memory and a token during an operation), read the install's labels, and spend the team's credit. Keep CodeHarden's sandboxes in a project of their own and use a team-scoped token with an expiry.
- **A public preview link (C9) is an inbound channel past the egress allow-list.** The gate runs in the sandbox's runner, the same user as the agent: an agent there can stop or replace it and serve anything on the opened port (it can't open another one: only the server opens ports, and only the gate's). The first opener wins, a chat app's link unfurler included; the holder gets whatever the dev server gives a browser on `localhost`. Its token travels in the link: through whatever it is pasted into, the browser's history, and Vercel's edge, which terminates TLS for `*.vercel.run` (whether it logs URLs is not known); it is single-use, so a copy is worthless once the link was opened. A close is confirmed by reading the provider's routes, not by trying the address. Behind the provider's proxy every connection may come from one address, so the gate's per-address cap may act as its total cap.
- **A handoff (C10) moves agent-made code and text across a trust boundary**, from a sandbox to this computer, at the person's request: the brief is quoted as the previous session's text, but the branch is checked out here and the project's setup runs on it. Any paired device can start one: a `wip:` commit of the files it confirms, a push of the session's branch and a paid sandbox start, within the caps; the same trust upstream gives a device that starts a session.
- **The runner image's floating parts** (§5, "Corrected in C7"): the base image, Chrome, the runner bundle's runtime dependencies and the OS packages follow their sources at preparation.
- **A turn that never ends at the spending cap** keeps its sandbox running until its run's current expiry (at most one extension step, an hour), because "running" comes from the sandbox runner's own events.
- **Provider credentials over the link** are readable by the agent in its own sandbox, as on a local session; a key at the proxy (C8) isn't, but is usable (above).

### 9.5 Git in a sandbox

Upstream's option A already brokers the user's GitHub token per server-initiated operation (clone, fetch, the push of `create_pull_request`, the workbench push), through an emptied credential-helper list and a helper scoped to `https://github.com`. Agents get no token. Three additions, all on the fork's side:

- **The token never enters a Vercel sandbox** (C8, on backends with `credentialInjection`). For each brokered operation the driver sets a network-policy rule for `github.com` and `codeload.github.com` that matches only a request whose `authorization` header carries a fresh random placeholder, and replaces it with the real token **[types: header matchers and transforms]**; the runner's git gets the placeholder through the same scoped helper; the rule is removed in a `finally`, retried, and the operation reports an error if it can't be removed. Operations on one sandbox are serialised so two can't clear each other's rule. The policy update applies to the running session **[docs]**. What remains: the placeholder is readable inside the sandbox while the operation runs, and works for any ref of the repository then (below, "Changed by the final review"); it is worthless after it.
- **Pushes only to the session's own branch** (C6, every sandboxed backend). The broker accepts a push from a sandbox runner only for the branch the session was created with: never the repository's default branch (and never `main` or `master` in any case), no force, no tags, no deletes, no refspecs, to the literal `https://github.com/<owner>/<repo>.git`, after checking the clone's git config files for `url.*.insteadOf` rewrites. **Branch protection on the default branch is the real boundary**: a run taken over by its input shares the sandbox with the push. So C6 also reads the default branch's protection or rulesets once per project (`GET` only, with the user's token on the server) and shows "Default branch not protected: protect it before running sessions in sandboxes" on the project and the Sandboxes page.
- **Narrower tokens per operation: later, the owner's decision.** The user's token (a `gh` login or a classic token) can't be narrowed per call. Narrowing to one repository and to read for clones, contents write for pushes, and issues and pull requests for the GitHub tools needs **GitHub App installation tokens** (the owner creates and installs an app; its private key goes in the keychain; the server mints a short-lived token per operation with `repositories` and `permissions`, failing closed rather than widening). It also unlocks **signed commits**: a branch replayed through GitHub's Git Data API as the app is signed by GitHub, for repositories whose rulesets require signatures (no Git LFS; SHAs change, trees don't; never forced). Whether a user token's API-made commits are marked verified is **[not verified]**. Until then, C6 reads whether a ruleset requires signed commits and says so before a session starts, instead of failing at push time.

**Built in C6** (git):
- **The push rule sits where every command to a sandbox's runner passes**, not in `git-broker.ts`: the broker isn't told which operation it serves, so a check there could not tell a push from a clone. `RunnerClient.request` holds each `git.push` to a runner whose record is a sandbox (`harden?.command`, from the hub), asks the runner for the clone's effective config and hooks (`harden.git.inspect`), and sends the push only when `pushRule` (`apps/server/src/harden/sandboxes/push-rule.ts`) allows it, naming the session's branch; otherwise 403 `sandbox_push_refused` with the reason. It covers `create_pull_request`'s push, the workbench push and any later one. Refused: a branch that isn't the session's own, the default branch (the project's, GitHub's, the session's base) and `main`/`master` in any case, `forceWithLease` (so the pull request's retry with a lease is refused in a sandbox), a `+`, `:`, tag, `refs/` or two-refspec name, a remote other than `origin`, `origin` not exactly the project's URL (one URL, no `pushurl`), any `url.*.insteadOf`/`pushInsteadOf` in the clone's own config or one elsewhere that applies to the URL, a mirror, `push.followTags`, pushing submodules, a proxy, a CA or certificate checks off, `core.hooksPath`, and a `pre-push` or `reference-transaction` hook. Home-runner pushes don't pass it.
- **Branch protection** is read once per project (`protection.ts`: the repository's default branch, `GET …/branches/:branch` `protected`, the branch's rules, and classic signature protection when readable), kept in memory, again on "Check again". The picker's list carries it (`HardenPlacements.protection`): the warning for an unprotected branch and, before a sandbox session starts, for required signatures; the project page and the Sandboxes page's per-project rows show it.

**Changed by the second review** ("Review fixes 2" in the phases file):
- **The rule is not the only thing between a config key and the default branch.** Git maps a refspec without a colon through `remote.<name>.push` and, with `push.default=upstream`, through `branch.<b>.merge`, and a config padded past the inspect's limit could hide a `pushurl`. So a sandbox's runner is never sent `git.push`: an allowed push becomes `harden.git.push`, which the server fills in (the literal URL, the session's own branch as the server assigned it, the brokered credential). The runner pushes `<commit>:refs/heads/<own branch>` to that URL from a throwaway bare git folder that borrows the clone's objects, with system and global config off, an empty home and hooks folder and the runner's `GIT_*` variables dropped: no config, include, rewrite, hook, credential helper, proxy or CA setting of the clone or the sandbox user is read for it. It then records the clone's `origin/<branch>` and upstream, as `-u` would.
- **More refusals**: `remote.origin.push`, `remote.origin.vcs`, `remote.origin.receivepack`, `push.default=upstream` or `tracking`, and a listing the runner marks truncated (more than 4,000 entries, a key or value cut short, more than 64 hooks, a listing git stopped part way). A listing that isn't whole is a refusal.
- **The session's own branch is the server's**: the clone records the branch the server asked for; a runner that reports another one gets no push, and the refusal says why.
- What is unchanged: while the push's git process runs, the brokered token is in its environment, which an agent running as the same user could read; branch protection stays the real boundary.

**Built in C8** (the token at the proxy, `apps/server/src/harden/sandboxes/injection/`):
- **Every brokered git operation** of a sandbox whose backend has `credentialInjection` (a clone or fetch, `workspace.prepare` with a credential, and the push, `harden.git.push`) is carried by the fork's runner hook (`runner-hooks.ts`; `RunnerClient.request` returns the hook's result, one call site). The runner's command carries a fresh random placeholder (`ch-ph-` and 48 hex digits) as the credential's password, through the same per-command inline helper (the push's folder still reads no git configuration); the token itself goes only into the rule.
- **The rule**: on `github.com` only (a traced clone contacts only it: `info/refs`, then `git-upload-pack`; a push uses `git-receive-pack`), for a request whose `authorization` is exactly the placeholder's Basic credential, on that repository's paths (`^/<owner>/<repo>(\.git)?/(info/refs|git-upload-pack)$` for a clone or fetch, `git-receive-pack` for a push) and `GET`/`POST`; it sets the real Basic credential and pins `host`. `codeload.github.com`, named in the plan above, is never contacted by git and gets no rule.
- **For the operation's duration only**: it is laid with `Session.update` (the running session, never the saved configuration, so a stop or a crash leaves no rule in the next run), the command is sent, and in a `finally` the policy without it is written and the removal checked by behaviour: `GET https://github.com/<owner>/<repo>.git/info/refs?service=git-upload-pack` with the placeholder, from a command the driver starts in the sandbox, must get GitHub's 401 (a bogus Basic credential gets 401 even on a public repository; with the rule live the real token gets 200). Three tries; if it still can't be confirmed, the sandbox is stopped through the lifecycle (`policy_stop`, its timeline says why) and the operation fails with 503. An update that failed when laying the rule counts as live: nothing is sent, and the removal runs the same way.
- **Serialised**: every write to one sandbox's policy goes through one lane (`PolicyLanes`), and an operation holds it from laying its rule to confirming it gone, so two operations never overlap and a key or host change waits for it.
- **Every link writes the whole policy again** (above), so a rule left by an operation the server didn't see finish is gone at the next link.
- **Limits** (corrected by the final review, below): while the operation runs the placeholder is in the git process's environment and the rule is live, so an agent that reads it can use the token for that repository's git requests until the rule comes off. A clone's `workspace.prepare` also runs the project's setup commands, so the rule stays live (with its placeholder only in git's own environment) until setup ends. The behaviour check runs inside the sandbox, so an agent with root there could forge its answer; the rule still never outlives the run, and the next link rewrites the policy.

**Changed by the final review** (the push window, I-A; the fail-closed stop, I-B):
- **What the rule limits, and what it doesn't.** It limits the token to one repository (the project's, compared with `project.github` case-insensitively before anything is laid), to git's endpoints there (`info/refs` and `git-receive-pack` for a push) and to the push's duration. It doesn't limit which refs: the ref updates are in `git-receive-pack`'s body, which a header rule can't see, so while it is live an agent holding the placeholder can create, move, force or delete any branch or tag GitHub doesn't protect, and it can open the window itself (`create_pull_request` → the push). The app's own push stays the session's branch, never forced.
- **The window is the push, capped by its size.** The rule is laid just before `harden.git.push` is sent and taken off as soon as the runner answers (its git process has exited). The push rule asks `harden.git.inspect` (with the session's branch) how many bytes of objects the clone holds that no `origin` ref reaches (`git rev-list --objects --disk-usage refs/heads/<branch> --not --remotes=origin`), and the push carries `timeoutMs = hardenPushWindowMs(bytes)`: 20 s, plus a second per 512 KiB, at most 5 minutes; 2 minutes when git can't say. The runner kills git past it; the server takes the rule off at it plus 5 s whatever the runner says. A bigger push gets a longer window, never a refusal, so an agent can still stretch it to the cap by adding objects.
- **Detection.** `injection/ref-watch.ts`: just before the rule is laid, the server reads every branch and tag of the repository with its own GitHub access (`GET …/git/matching-refs/heads` and `…/tags`, never through the sandbox); a push whose refs can't be read is refused (503, nothing laid). Once the rule is off (or the sandbox is being stopped) it reads them again; any ref other than the session's own branch (and the own branches of other pushes of this server in flight at the same time) that appeared, moved or disappeared is a **security notice**: an inbox item (`message`, high priority, "needs you") naming each ref with its commits before and after, and a warning in the session's timeline. Refs that can't be read after the window are reported the same way ("isn't known"). The session is **held** while its notice is open: `SandboxLifecycle.wake("turn")`, `answer` and `turnRefusal` refuse with 409 `security_hold`, on every device, until the person resolves or dismisses the item; the hold lives in the inbox, so a restart keeps it. Someone else pushing in the window (the person, CI, a bot) shows up too, and the notice says to dismiss it then. A change undone within the window isn't seen.
- **What GitHub is asked about protection** now includes the repository's active rulesets (`GET …/rulesets`, each `GET …/rulesets/:id`): whether one covers every branch (`~ALL` or `refs/heads/*`) and one every tag with a rule that stops an update, a force push, a deletion or a creation (`HardenRepoProtection.otherRefs`). The project's page adds a line ("Other branches: … Tags: …") and the advice: rulesets on every branch and tag, updates allowed only on the branches sessions push to, at the least the default branch protected.
- **What closes it properly: later, the owner's decision** (also in the phases file's "Later"): a narrower token per operation, a GitHub App installation token scoped to the one repository with `contents: write`, whose reach rulesets limit; a push made from the server itself instead of the sandbox is the other way. Not built.
- **A fail-closed stop that fails is retried.** `failClosed` first books the sandbox in `<home>/harden-sandboxes/must-stop.json` (written whole; `must-stop.ts`), then starts the stop without waiting (a failed write can come from a link's own handshake, which the stop's dropping of that link would wait on); the operation fails at once. The lifecycle's minute tick (`lifecycle-must-stop.ts`) stops every booked sandbox again until its provider reports it stopped, failed or gone, which alone takes it out of the book; a restart reads it back. Until then the rule counts as live and nothing reaches the sandbox: its lane is closed (`PolicyLanes`: queued work and work asked for later is refused with 503 `sandbox_must_stop`), and `CloudExecutionBackend.guards` refuse every resume (a wake, a rollover, reattach, the clone check) and every link (the link's process is refused at each connect). The Sandboxes page lists it as **Must stop** with the reason and the attempts.
- **One lane per sandbox, always.** A lane that fails closed is kept, closed, never replaced, so two writers can't run on one sandbox around the stop; it opens again (`reopen`, its memory cleared) once the stop is confirmed. A session-only write first checks that the sandbox runs: one that stopped by itself mid-operation has no live rule, and its operation keeps its own error instead of a 503.

### 9.6 Package install scripts

- **Default**: off for factory and automation sessions in sandboxes (nobody watches them), on for sessions a person starts; a per-project switch ("Install scripts in sandboxes: Off / On") overrides it. Docker and cloud backends alike; it is runner-side.
- **How**: before the setup command, the runner writes the user-level settings npm, pnpm (both its `.npmrc` and its own `config.yaml`, which newer versions read), Yarn 1 and Yarn 2+ honour, appending a line only when it isn't there. Scripts run by name (`pnpm run build`) are untouched.
- **What it costs**: native builds (and a pnpm build allow-list in the repository) are skipped and the install still exits 0, so the first sign is a later failure; the setup's failure hint names the switch, and a project whose install step matters names it in its setup command.
- **What it is**: a default, not a boundary: files an agent with a shell can change. It stops the automatic case a compromised package relies on.
- **Built in C6**: `harden.installScripts` is sent with the credentials on every link, so before setup. The runner writes (or takes out) one line in each of `~/.npmrc`, `~/.config/pnpm/rc`, `~/.config/pnpm/config.yaml`, `~/.yarnrc` and `~/.yarnrc.yml` of the sandbox user's home, which only a runner started as a sandbox's has (`--backend` other than `local`): a runner on this computer never writes into the person's home. "A person" is a session `startedBy.kind === "user"`; PM, orchestrator, factory and automation sessions are off by default. A failed setup's output tail ends with the hint while they are off.
- **Changed by the second review**: a repository's own `.npmrc`, `.yarnrc`, `.yarnrc.yml` or `pnpm-workspace.yaml` beats the user-level files, so while scripts are off the runner also sets the variables that beat them (`npm_config_ignore_scripts`, `pnpm_config_ignore_scripts`, `YARN_ENABLE_SCRIPTS=false`, `YARN_IGNORE_SCRIPTS=true`) for every provider session and, in the sandbox's own runner process, for everything it starts (setup, the dev preview's prepare step, terminals). A sandbox's runner starts with scripts off and only the server's delivered "on" lifts them, so a failed or late delivery leaves them off. Verified with real offline installs for npm 11, pnpm 10.12 and pnpm 12.18. Not covered: pnpm 10 when the project's own `pnpm-workspace.yaml` sets `ignoreScripts: false` (that file beats pnpm 10's environment), Yarn (from its documentation, not run here) and Bun (not in the image).

## 10. Lifecycle, reporting and cost

### 10.1 Lifecycle (cloud backends; upstream's Phase 7 covers Docker)

| Control | Behaviour |
|---|---|
| Idle | Stop after N minutes idle (default **5**, the owner's rule of 2026-11-28; was 15): no running turn, no typing in a terminal, no browser viewer, no dev preview in use (a request through its public link within about a minute, final review; a preview that merely runs doesn't count). Stop keeps the disk |
| Waiting on a person | A question or approval left unanswered, or a terminal the runner says is open but nobody types in, keeps a sandbox at most M minutes (default **5**; was 60; never less than the idle stop) after the last turn, message, keystroke or viewer. Stop keeps the disk and the session's place; answering, a message or a new terminal wakes it. A running turn is never stopped for either |
| Resume after a stop to save cost | The session's timeline and its open approvals' and questions' inbox items say "stopped to save cost; answering wakes it". **A question's answer** is recorded on the question and carried into the message the cut-off turn continues with, so the agent doesn't ask again (a question CodeDen's `ask_user` asked that outlived its turn is answered as a message, as upstream does). **An approval** is never applied to the call the agent makes again: the old request ends undecided and the agent asks again once the sandbox runs. An answer the gate refuses (spending or concurrency cap) records nothing |
| At the spending cap | Only a turn the server itself sees running (`starting`, `running`, or a message being delivered) keeps a sandbox going; everything else stops at the next tick, a running turn's sandbox once its turn ends. No new turn, message, answer that needs a wake, queued message or dev preview starts there. A sandbox runner's own report (terminals, sessions) never extends spending past the cap |
| Wake | On send, an answer, a new terminal or the files list: resume through the same gate a start passes (spending cap, ledger, concurrency), start the runner, re-link (§5.3). A wake during a stop waits for it; a message during the stop's decision calls the stop off. Other panels of a stopped sandbox (a file's content, git, the diff, the browser) answer "stopped" (409 `sandbox_stopped`) and don't wake it |
| Run cap | Extend while active; roll over at the cap (§5.3) |
| Concurrency | Per-backend cap (default 4); a start past it is queued with the existing "queued" status and starts when one stops |
| Delete | With archive, by upstream's rule (unpushed-work check; a stopped sandbox is resumed to check, which costs a short run); deletes its snapshots too |
| Orphans | On start and hourly: this install's sandboxes (by the `codeharden.install` tag) with no live session are stopped, and after 7 days listed for deletion on the Sandboxes page; never deleted unasked while the unpushed check can't run |
| Clock | Every timer takes an injected clock (`support/test-clock.ts`), so tests move time without real timers |

### 10.2 What is surfaced where

| Figure | Source | Where it shows |
|---|---|---|
| State, region, size, run started, run ends | driver `get` (Vercel: `status`, `region`, `vcpus`, `memory`, `expiresAt` **[types]**) | Sandboxes page; session header chip ("☁ Vercel · iad1 · 21 h left") |
| Live CPU, memory, disk | **`harden.stats`**: the runner reads its own cgroup and `/proc` every 15 s while someone looks, over the link | Sandboxes page; the chip's tooltip. The same on Docker and every cloud backend |
| Active CPU, wall time, network per run | Vercel after each run (`activeCpuUsageMs`, `networkTransfer`, `duration`), cumulative per sandbox **[types]** | Compute ledger, reports |
| Cost | Usage × the dated price table in contracts (`HARDEN_SANDBOX_PRICES`, with `asOf` and the source URL, like `ModelPrice`): active CPU + memory GB-hours + creations + snapshot GB-months | Ledger (`estimated`), Sandboxes page, reports, budgets |
| Runner log | `logs()` of the runner's own command (stderr), scrubbed | Sandboxes page › a sandbox › Log |
| Stop reasons | `stopReason` (`timeout`, `error`, …) **[types]** | The session's timeline ("The sandbox reached its 24 h run cap and was resumed") |
| Webhooks | Not used: they need a public endpoint | — |
| Policy events | Each egress change, injected-credential rule set and removed, blocked setup host | The session's timeline and `<home>/logs/harden-sandboxes.log` (names and hosts, never values) |
| Runner log (built in C8) | The runner command's own output through the driver (`runnerLog`, capability `processLogs`) | A **Log** button on a running cloud sandbox's row on the Sandboxes page (`GET …/sandboxes/:name/log?backend=`): read for 2 s when opened, never polled or kept, the newest 400 lines and 128 KiB, every stored sandbox key and the GitHub token redacted by value and anything token-shaped by the shared rules; a stopped sandbox isn't woken for it (409). Any signed-in device may read it |
| Traces | **Not exported.** The transcript, tool calls and checkpoints stay in CodeHarden's own database, as for local sessions; prompts, code excerpts and model output never go to a provider's trace store. An OpenTelemetry export is "Later" and the owner's decision, since it would ship private code off this computer | — |

### 10.3 The compute ledger and budgets

- `ComputeUsageEntry`: `backend`, `recordId`, `sessionId`, `projectId`, `source` (upstream's `UsageSource`), `runStartedAt`, `runEndedAt`, `wallMs`, `activeCpuMs`, `memoryGbHours`, `ingressBytes`, `egressBytes`, `costUsd`, `costSource` (`estimated` from reported usage, or `estimated-live` while a run is open: wall time × memory, CPU unknown), `priceAsOf`.
- Stored in `<home>/harden-sandboxes.db` (its own schema version table; added to backups through one call site). One row per finished run, plus one open row updated each minute.
- **Reports** (Usage page): a "Compute" column beside tokens, labelled estimated, per session, project and source. **Budgets** (daily, monthly, per project) and **factory limits** count compute with tokens (one call site in each check). **Spending caps** per backend (§14, question 3) stop new starts and stop idle sandboxes when reached.

**Built in C4** (the full list is "Built in C4" in the phases file):
- The ledger is `<home>/harden-sandboxes.db` through `node:sqlite` with a `meta` schema-version table; a run is split at local midnight (usage timezone) into one row per day (`<runId>@<day>`), and a live row is replaced by the finished one. A marker file, `<home>/harden-sandboxes-ledger.json`, makes a ledger that is gone after use `missing` rather than a fresh zero. Upstream has no database backup, so it is in none.
- An unreadable or missing ledger never stops the server: it is reported, refuses every new sandbox, every wake and every other resume (reattach included) on the cloud backends until it reads (or a new one is started, setting the old file aside), and adds nothing to budgets meanwhile.
- `HARDEN_SANDBOX_PRICES` has the scripted backend's row and Vercel's Pro `iad1` rates read on 2026-11-28 (active CPU $0.128/h, memory $0.0212/GB-h, transfer included in Pro, creations $0.60/M, snapshots $0.08/GB-month); other regions differ, which C7 checks.
- The spending cap and the hourly warning are `monthlyCapUsd` (default $20) and `hourlyWarnUsd` (default $0.50, chosen here) per backend; raising or clearing either is this computer only.
- The Usage page's compute figures are a section of their own (total; per session, project, who started) rather than a column inside upstream's top-sessions table, so upstream's table is untouched.
- Lifecycle (§10.1): idle stop drops the link and marks the sandbox so a restart leaves it stopped; a message, a new terminal or the files panel wakes it. Rollover and extension follow §5.3 with a ten-minute window. The concurrency cap uses upstream's `queued` status and queue. The sweep stops this install's running sandboxes (by a new `codeharden.install` label) with no live session, never deletes, and leaves sandboxes made in the last ten minutes alone.

**Changed by the review fixes** (after C5; "Review fixes" in the phases file):
- **One gate.** Every start and every resume of a paid sandbox passes `CloudSandboxes.admit`: a start, a wake, the forced resume of a turn its provider cut off, a rollover, reattach after a restart and the wake that checks a clone before Delete. It refuses at the spending cap, while spending can't be counted (an unreadable or missing ledger, no price), and at the concurrency cap. Reattach with an unreadable ledger resumes nothing that is stopped, and says why in the session's timeline.
- **What the cap counts.** A finished run at its cost; a run still going at its upper bound (`boundUsd`: every vCPU busy for its wall time plus memory, from the price table or the driver's own estimate), labelled estimated; a run whose usage couldn't be read when its sandbox was removed as `usage-unknown` at that bound. A row that can't even be bounded makes the backend's month `unknown` (refused). Budgets and reports keep the measured cost.
- **Prices are per region.** `HardenSandboxPrice.regions` (null: every region); a backend set to a region no row covers, the provider's default included, can't start sandboxes unless it reports dollars itself. Vercel's row is for `iad1` only; C7 names the region its default is.
- **Every removal books the last run** (archive, Delete, a forced delete, a project's archive, a failed provisioning): the sandbox is stopped first so its provider reports the run.
- **This install's sandboxes** are filtered in the generic layer (`CloudExecutionBackend.listOwn`, by the summary's `installId`), whatever a driver's `list` returns; an unlabelled sandbox is never this install's. `apps/server/test/support/driver-contract.ts` is the contract every driver's test runs.
- **Starting a new ledger** carries this month's spending (per backend and day, at the bound) from the set-aside file when it still opens; when it doesn't, the confirm dialog says plainly that the month's caps count from $0 again.
- **Other devices** may lower, not raise, concurrency, the run cap, the idle stop and the new waiting stop, like the spending cap and the warning.

**Changed by the second review** ("Review fixes 2" in the phases file):
- **A usage-unknown run is booked in its region** (its live row's, else where the backend puts new sandboxes), and a run whose region isn't known is bounded at the backend's highest rate over its regions. The driver contract asks that bound for every size in every region a driver offers.
- **A month that can't be counted has a way out.** The page names the run that makes it so, and on this computer takes what the provider billed for it (`POST /api/harden/sandboxes/ledger/settle`); the run's rows become `entered` and count at that figure. It is never counted as zero meanwhile.
- **No extension at the cap.** While the cap refuses work, a running turn's run isn't extended; it ends at its current expiry and the sandbox is held, as the timeline says.
- **Every driver call has a deadline** in the generic layer, so a provider that never answers fails that one operation with a reason; the tick goes on with the other sandboxes and backends.

**Changed by the review of C7** ("Review fixes 3" in the phases file):
- **Snapshot storage is booked.** Each snapshot a backend stores for this install (a stopped sandbox's disk, a region's runner image) is booked once a day at the size the provider reports, or the disk's 64 GB when it doesn't say, at the price table's GB-month rate (taken as 30 days), each day whole, from its making (at most 31 days back) to today; rows `storage:<snapshot>:<day>`, cost only. The month, the cap and budgets count it; the page says so. **Changed by the final review:** with the 5-minute stops a sandbox's snapshot is replaced many times a day, and a row per snapshot id booked each a whole day (up to about 24× too much). A sandbox's snapshots are now one row a day, `storage:<sandbox>:<day>`, at the most it held at any hourly reading (the sum of its snapshots then); a later, smaller reading never lowers it. A runner image keeps `storage:<snapshot>:<day>`.
- **A runner image's builder run is booked** before the builder is removed, as every removal's last run is.
- **Data transfer by plan**: included on Pro and Hobby, the region's rate on Enterprise and when the plan can't be read (never free by default).
- **Only sandboxes this install made count.** A label is a tag anyone with the provider's project can set, so a labelled sandbox is this install's only when the server's own book (`<home>/harden-sandboxes/<backend>-created.json`, names only, written before each create) names it too; a server from before the book adopts what it finds at its first listing, once. **Changed by the final review:** the book is written whole (a temporary file renamed over it, `atomic-file.ts`). A book that still can't be read is set aside and turns **suspect** (recorded in the file, so a restart keeps it): every sandbox carrying this install's label then counts as this install's (booked, counted against the caps, stopped by the sweep when no live session uses it, never deleted unasked), instead of none, so a real sandbox is never left running unmanaged; the page lists the backend and marks those rows. Names the server's own runner records hold are booked again whenever they are listed (only this server makes records), and the book is sound again once no labelled sandbox it doesn't know is left. A create given up on that the provider finished anyway is removed by the lifecycle's minute tick as soon as a listing shows it (no longer only by the hourly sweep); an abandoned name that never shows up is dropped after a week.

**Rolling back** to a build without the fork's backends (an older CodeHarden, or upstream): such a build doesn't know the ids `fake-sandbox`, `vercel-sandbox` or `cloudflare-sandbox`, which `projects.execution_backend` and `runners.backend` may now hold (no database constraint stops them). Its schema check refuses those rows, so a project set to one may fail to load or its sessions fail to start. To go back safely: first, on this build, set every project that runs on a cloud backend back to "This computer" or Docker (Settings › Sandboxes › default, and each project's backend) and archive the sessions that run in cloud sandboxes (which deletes their sandboxes by upstream's rule, after their unpushed work is pushed); then install the older build. The fork's own files (`<home>/harden-sandboxes.json`, `harden-sandboxes.db`, `harden-sandboxes-ledger.json`, `harden-session-placements.json`, the fake backend's `harden-sandboxes/` folder) are ignored by an older build and read again by a newer one; sandboxes left at a provider keep billing their disks until deleted on the provider's own console.

### 10.4 Dev servers and public preview URLs

- **In the sandbox**: the dev preview command (only from `<home>/dev-preview.json`, as `docs/dev-preview.md` rules) is started **by the runner in the sandbox** through `starter.ts`, never from the repository or an agent. Upstream's dev preview runs processes on the server's machine and treats a session without `worktreePath` as ineligible; the fork adds a runner-side process (`harden.preview.start/stop`, the same process-family rules as `process-table.ts`) and the browser panel opens it on the sandbox's `localhost`. The Dev Servers page lists it with its backend; its stop is the owning switch's own off path.
- **Built in C5** (the full list is "Built in C5" in the phases file): the runner's `harden.preview.start/status/stop` (`apps/runner/src/harden/preview.ts`) run the same engine as a preview on this computer, which moved to `packages/providers/src/harden/dev-preview/` for that (process-family rule included). The server's `SandboxPreview` mirrors a run by a random id and believes only that run's answers from the session's own runner; the link is rebuilt as `http://localhost:<the run's port>` and opened only in the session's browser panel (`POST /api/dev-preview/sessions/:id/open`). Docker and cloud sessions alike. A preview counts as activity except at the spending cap; a stop or rollover ends it with the reason shown; a start wakes the sandbox first. A run the runner hears nothing about for two minutes ends there. Sandbox previews don't count against this computer's preview limits. The confirm dialog asks "Run these commands in this session's sandbox?" from such a session; one confirmation covers the project's commands everywhere.
- **Public URL (opt-in, per preview, this computer only)**: the runner starts a small token gate on a port the sandbox exposes (`openPort`), forwarding to the dev server on `localhost`. The URL carries a random token once (`?t=`), which the gate turns into an HttpOnly cookie; anything without it gets 401. The token is per preview, shown once, revoked when the preview stops. Vercel offers no auth on port URLs **[docs]**, so the gate is the protection. Decided by the owner (§14 question 4): opt-in per preview, this computer only, behind the gate, never for factory or automation sessions.
- **Built in C9** (the full list is "Built in C9" in the phases file): "Allow public preview links" per backend on the Sandboxes page (off by default; on is this computer only; "Not available" without `publicPorts`); "Make a public link…" on a running sandbox preview's strip, behind a dialog with the owner's three statements (`HARDEN_PUBLIC_LINK_WARNING`); the link shown once with Copy, then "Public link · made …" and "Revoke link" on the strip and the Dev Servers page. The server makes a 256-bit token and sends the runner only its SHA-256 (`harden.gate.open`); the gate (`apps/runner/src/harden/gate.ts`) compares digests in constant time, trades the token once for a `__Host-` cookie (HttpOnly, Secure, SameSite=Lax) and redirects without it, forwards only to the preview's loopback port with its cookie and the hop-by-hop headers taken out, passes WebSockets through the same check, caps headers (16 KiB) and bodies (16 MiB), and adds no CORS headers. Only the gate's port is opened (`openPort`, Vercel `update({ ports })`), and it is closed (confirmed by reading the routes) when the link is revoked, a new one is made, the preview stops or fails, the sandbox stops or rolls over, or a restart finds it left over; a close that can't be confirmed stops the sandbox (`link_stop`). A link is never activity.
- **Changed by the final review** (C9): a link has its own **lifetime**, the backend's `publicLinkMinutes` (5 to 1,440, default 60; another device may only shorten it), shown in the dialog and counted down on the strip and the Dev Servers page; the tick and every settings save revoke a link past it. Switching **Allow public preview links** off, turning the backend off or removing its credential **closes every open link on it at once** (the credential's removal closes them first, while the provider can still be asked), and the sweep treats a link on such a backend as not live, so it holds after a restart. **A running preview alone is no longer activity**: the gate records when it last forwarded a request (a browser's WebSocket message counts) and reports it in `harden.preview.status` (`gateIdleMs`); the server counts it only while it holds the link, and only within 90 s; a viewer of the session's browser panel still counts. So an unused preview lets its sandbox stop by the 5-minute rule. The dialog's statements (`HARDEN_PUBLIC_LINK_WARNING`, four lines now) say this. The gate refuses a path that normalises to `//host` (the open redirect), learns its public origin once the port is open (`harden.gate.origin`, one more `case` line in upstream's `runner/src/commands.ts`) and refuses another site's `Origin` (or `null`) on the token exchange, a WebSocket upgrade and anything but `GET`, `HEAD` and `OPTIONS`, and trades no token until it knows its origin; it drops a `Set-Cookie` for its own cookie from the dev server's answers (a 101 included) as well as the cookie from forwarded requests; it caps connections per remote address (64) and in all (256), with a 10 s headers timeout, a 60 s request and idle timeout, and up to 30 quiet minutes for a WebSocket (`gate-limits.ts`). A link port left open (a close that failed) is closed before any resume of its sandbox (`CloudExecutionBackend.guards.beforeResume`), and the resume is refused while it can't be.

## 11. Relation to upstream

| Upstream piece | Fork does | Expected conflict | Offer upstream? |
|---|---|---|---|
| 4a `ExecutionBackend`, `SandboxService` | Implements the interface; extends the service (one call site in `server.ts`, built in C1) | Upstream making `SandboxService` multi-backend (its phase 6) changes the methods the wrapper calls: the sync PR adapts the wrapper | **Yes**: a small PR making `SandboxService` take several backends and `SandboxRef` a union would serve Upstash and remove the wrapper |
| Backend enums | Spreads fork ids | Upstream adding `upstash-box` to `ProjectExecutionBackend` touches the same line | No (fork ids) |
| 4b provider credentials | Builds env-only delivery as `harden.credentials` (§9.2) | None textually; when upstream ships `runner.credentials`, a follow-up on `harden` moves to it and deletes the fork's | **Yes**, the env-only part (mode 1) needs no decision on `agent-execution.md` |
| `agent-execution.md` | Uses mode 1 only; no per-session homes, no broker, no file logins | None | It stays upstream's proposal; the fork adopts the broker when upstream builds it |
| 5 picker, Settings › Runners | Builds "Runs on" and the Sandboxes page in fork files; `hardenPlacement` on the start request | Upstream's own per-session field and picker: the sync keeps one picker that reads upstream's field, and the Sandboxes page lists upstream's runners | **Yes**, the per-session override field |
| 6 Upstash Box | Nothing; the neutral layer could carry it | None | — |
| 7 lifecycle, `compute` rows | Lifecycle for cloud backends; compute ledger in its own file | Upstream's `compute` rows in the usage ledger: the fork then writes there and drops its file (a migration step in that sync) | Later, once both exist |
| 8 self-hosting guide | Nothing | None | — |

**Rules kept.** Contracts first; files under ~400 lines; capabilities, not ids; heavy UI on demand (the Sandboxes page is a lazy route); events append-only (runner lifecycle uses upstream's existing `runner.*` events, so no new event type); the dev preview and Secure Foundation rules in `AGENTS.md`; every new call site in `CALL_SITES`.

## 12. No loss of function

Legend: ✓ works as today · ≈ works differently (how) · ✗ not possible (why → decision or phase).

| Feature | This computer | Docker (upstream 4a) | Vercel Sandbox | Cloudflare |
|---|---|---|---|---|
| Transcript streaming | ✓ | ✓ over the link | ≈ over the link through Vercel's API; latency measured in §13 | ≈ over a WebSocket to the user's Worker (§6.2) |
| Approvals, questions | ✓ | ✓ | ✓ | ✓ |
| Steering, interrupt | ✓ | ✓ | ✓ | ✓ |
| Plan mode | ✓ | ✓ | ✓ | ✓ |
| Resume | ✓ | ✓ same container | ≈ across stops: runner restarts, provider resume (§5.3) | ≈ from the last snapshot or R2 backup; work since an unplanned host restart is lost (§6.3) |
| Fork a session | ✓ | ✗ clone runners refuse it (upstream §9.1); substitute: a new session on the branch ("Continue on …", built in C10) | ✗ same; later: `Sandbox.fork` **[types]** with a reset journal ("Later") | ✗ same; later from a snapshot |
| Checkpoints, diffs | ✓ | ✓ | ✓ | ✓ |
| Files panel | ✓ | ✓ `fs.*` | ✓ `fs.*` | ✓ |
| Terminals | ✓ | ✓ | ≈ lost at a stop or run cap; reopened after | ≈ as Vercel |
| Browser panel | ✓ native views in the desktop app | ≈ screencast; the image has no Chromium yet (upstream) | ≈ screencast; Chromium in the snapshot | ≈ as Vercel |
| Dev preview, Dev Servers page | ✓ | ≈ runner-side in the container (built in C5; the fork's own eligibility refused it before); opens in the session's browser panel | ≈ runner-side in the sandbox (built in C5, tested on the scripted backend); a public link, opt-in, behind the token gate (built in C9; live check is the owner's) | ≈ as Vercel |
| MCP tools (`share_to_chat`, `attach_evidence`, `generate_image`, `browser_screenshot`, `report_progress`, `ask_user`, …) | ✓ | ✓ through `WorkspaceFs` and MCP over the link; `share_to_chat` from the temp folder isn't offered (upstream §10) | ✓ same | ✓ |
| `create_pull_request`, GitHub tools | ✓ | ✓ brokered push; no `gh` for agents | ✓ same | ✓ |
| Setup scripts, `.codeden/project.json` | ✓ | ✓ in the clone | ✓ in the clone; tools the user installed on their machine aren't there | ✓ |
| Package install scripts | ✓ | ≈ off for factory and automation sessions (§9.6) | ≈ same | ≈ same |
| Agents' web access (fetching docs, searching) | ✓ | ✓ open (no policy on Docker) | ≈ GitHub, registries and provider APIs only by default; "Open internet" or added hosts per project (§9.3) | ≈ same, through the Worker |
| User-level agent config (memory, skills, MCP servers, hooks) | ✓ | ✗ empty provider homes → upstream `agent-execution.md` issue 2 | ✗ same; the picker says so; adopted when upstream builds it | ✗ same |
| Project-level agent config (`.claude/`, `AGENTS.md` in the repo) | ✓ | ✓ | ✓ | ✓ |
| Providers that need credentials | ✓ | ≈ env credentials stored for sandboxes (built in C6) | ≈ env credentials (built in C6), or injected keys (C8) | ≈ C6 |
| Subscription logins (Codex `auth.json`) | ✓ | ✗ | ✗ needs upstream's broker; API keys or `setup-token` instead (§14 q1) | ✗ |
| Automations | ✓ | ✓ follow the project's backend | ✓ follow the project's backend; compute counted | ✓ |
| Factory builder, reviewer sessions | ✓ | ✓ | ✓ follow the project's backend; caps queue; compute in factory limits | ✓ |
| Orchestrator, PMs, utility model, image engine via Codex | ✓ | stay home | stay home | stay home |
| Usage and budgets | ✓ tokens | ✓ tokens | ≈ tokens + compute (C4, C7) | ≈ |
| Archive with the unpushed-work check | ✓ | ✓ | ✓ (a stopped sandbox is resumed to check) | ≈ started from its snapshot to check; nothing is deleted when it can't be |
| Secure Foundation | ✓ server-side | ✓ unchanged | ✓ unchanged (it never runs in a sandbox) | ✓ |
| Local-only projects | ✓ | ✗ need GitHub → upstream "Later" (git bundles) | ✗ same; picker says why | ✗ |
| Windows-native projects | ✓ | ✗ Linux only | ✗ Linux x64 | ✗ |
| Offline | ✓ | ✓ once the image is built | ✗ needs the internet | ✗ |
| Voice, notifications, inbox, search | ✓ server-side | ✓ | ✓ | ✓ |

## 13. Manual checks (later, with the owner's account)

**What is still owed to a live account** after the final review is the checklist in `docs/sandboxes.md`, "Checking a new backend yourself" (the push window against a repository with rulesets, where the proxy sends a request, the swap on a real turn, a rule across a stop, the provider's API failing mid-operation, public links switched off and unused, the edge's logs, a handoff with a credential file, snapshot ids per day). PR #67's description carries the same list as "The owner's live pass".

**Run on 2026-11-28** (an agent, with the owner's own CLI sign-in on this machine, under the owner's limits: the owner's Vercel team only, one throwaway project made for it and deleted after, the smallest size, the Fake provider only, no GitHub or provider credential, no long-lived token: the script took a 12-hour OIDC token through `vercel link` and `vercel env pull` into a 0700 folder, read it once and deleted it). Run twice (the second after two fixes to what it printed); both passed every step. Figures from the second run unless both are given.

| Measurement | Result |
|---|---|
| Team's plan | Pro (read with the CLI); **not readable with the project's OIDC token**, so the page showed "plan couldn't be read" and the 45-minute cap |
| Test connection | available, 0.5–0.8 s, no sandbox made |
| Runner snapshot | 81 s / 111 s; 1.94 GB; from `vercel/sandbox/node:24`; Node v24.22.3, git 2.53.0, Google Chrome 158, Claude Code 2.1.332, Codex 0.172.0, OpenCode 1.19.6, node-pty built |
| Fake session start (message to first turn done, snapshot ready) | 5.3 s / 7.7 s |
| Link round trip (20 sequential `runner.status`) | min 84 ms, median 90–91 ms, p90 112–168 ms, max 173–180 ms |
| 1,000 requests at once (2,000 frames) | 309–372 ms: 5,400–6,500 frames a second (batched `writeStdin`) |
| One 4 MiB `fs.read` | 1.8–2.2 s, 4,194,304 bytes |
| `logs()` live | yes: replies arrive while the command runs (the link works at all only so) |
| Terminal | `pty.open`, input, `pty.close` worked |
| Browser panel | Chrome launched (`browser.open`), 1.6 s |
| Restricted network | `example.com` refused (`EAI_AGAIN`, DNS), `registry.npmjs.org` and `api.github.com` answered 200 |
| **Wake time** (a message to a stopped sandbox, until it is resumed, its runner restarted and linked) | **5.4 s / 6.2 s**; until the turn was done 5.7 s / 6.4 s |
| After the wake | clone and files kept, same journal, runner started again |
| Forced run cap (run cap 5 min, one tick) | rolled over: stop, resume, link, 12.8 s / 16.8 s |
| The sweep | an unused sandbox with this install's label made 11 minutes "ago" was stopped, not deleted |
| Delete | with an uncommitted change: `kept_changes`; forced: `removed`, the sandbox gone, the runner snapshot kept |
| Usage | Vercel reported 3 finished runs, 29.4 s active CPU, 44.4 s wall: $0.0016 at the iad1 rates; the ledger held $0.0039 for the day (4 runs of the session, one still at its upper bound, and the swept sandbox's run) |
| Token | not in any SDK call (create, commands, uploaded files, stdin), the server's log, the isolated home's files, or what the sandbox held (its `env`, 16 variables, and every file of the runner's home, 38 KB) |
| Cost | about $0.02 for both runs and the two probes of the images, against the Pro plan's monthly credit |
| Clean-up | no sandbox listed afterwards; all 10 snapshots (runner and session) deleted; the project deleted; no temp folder or link file left |

What it means: the link of §4 works as planned, full duplex through the API with no listener, at about 90 ms a round trip, well under the 1 s bar; batching keeps bursts cheap. A wake costs about 6 seconds, which supports the 5-minute stops. **For C8:** credential brokering terminates TLS for the domains with rules and adds "a unique, per-sandbox CA" to the system store **[docs]**; Node's CLIs need `NODE_USE_SYSTEM_CA=1` (not checked); the policy is replaced whole on each update, and readback is "sanitized and incomplete", so the driver must keep its own copy of the base policy and lay the per-operation GitHub rule over it; matching is on SNI, so a rule for `github.com` doesn't cover `codeload.github.com` unless listed; and a policy update is not atomic with the saved configuration (the running session can keep a new policy if saving fails), so the removal must be checked by reading the live session's policy where possible and retried.

**C8's live check** (2026-11-29; `apps/server/scripts/harden-vercel-proxy-check.ts`, not in `pnpm test`): an agent, with the owner's CLI sign-in, under the same limits as C7's (the owner's team only, one throwaway project made for it and deleted after, the smallest size, a 12-hour OIDC token the script took and read in-process, no long-lived token). **Fake values only**: every "secret" an obviously fake string, every placeholder random; no GitHub token, provider key or subscription token went anywhere. One 1-vCPU sandbox from `vercel/sandbox/node:24` with the pinned CLIs (`VERCEL_RUNNER_PINS`), its policy changed through the product's own driver (`setPolicy`, `probe`). Run three times (the second and third added controls); all three agree. The echo host was `httpbin.org` (with `www.httpbin.org` as "another host").

| | What was checked | Result |
|---|---|---|
| (a) | A rule on the echo host swaps a placeholder header | **Yes**: the echo showed the fake value, not the placeholder, and `Host` pinned. The GitHub rule's own shape (Basic credential, path regex, `GET`/`POST`) swapped on `…/o/r.git/info/refs?service=git-upload-pack` and a `POST` to `git-upload-pack`; not on another repository's path, a `PUT`, or `git-receive-pack` |
| (b) | No swap elsewhere | **None** for another host (`www.httpbin.org`), another header value, or after the rule was removed. The header's name matched in any case. A fronted `Host` on a terminated domain was refused by the proxy (403, "request authority does not match SNI") |
| (c) | The injected value through the API | **Not returned**: `GET /v2/sandboxes/:name` and `GET /v2/sandboxes/sessions/:id` (200) held the header's name but neither the value nor the placeholder; the SDK's read-back redacts values |
| (d) | Who trusts the per-sandbox CA (rule live, TLS terminated) | `curl` yes (also without its CA variables); `git ls-remote` of a public repository through a `github.com` rule yes (also without `GIT_SSL_CAINFO`); Node 24 `fetch` yes as commands start (Vercel sets `NODE_USE_SYSTEM_CA=1` and `NODE_EXTRA_CA_CERTS`), either alone is enough, without both `SELF_SIGNED_CERT_IN_CHAIN`. **Claude Code 2.1.332**: reached Anthropic ("Invalid API key") through the rule, also without the two Node variables; with `SSL_CERT_FILE` broken too, "Self-signed certificate detected". **Codex 0.172.0**: OpenAI answered "Incorrect API key provided: sk-FAKE-…" (the swapped fake), also with `SSL_CERT_FILE` broken (it reads the system store); its WebSocket transport failed at the proxy ("Attack attempt detected") and it fell back to HTTPS after five retries. **OpenCode 1.19.6**: OpenAI answered with the swapped fake key; Anthropic answered "invalid x-api-key"; with its CA variables broken, "self signed certificate in certificate chain". With the API hosts not allowed, the CLIs failed differently (no answer, "waiting for network"), so the answers above came from the APIs. The product's probe (Node `fetch` with `NODE_USE_SYSTEM_CA=1`) got the echo host's status through a terminated connection, and GitHub's 401 for the placeholder |
| (e) | Time to apply and remove | An update answered in 0.30–0.43 s; the swap was seen 0.57–0.61 s after asking, and was gone 0.65–0.70 s after asking |
| (f) | A whole-policy replace keeps the allow-list | `example.com` refused (DNS) and `registry.npmjs.org` 200 before, while rules were laid and after they were removed; with "open" plus a rule, the swap worked and `example.com` answered |

**Decided from it**: "At the provider's proxy" is enabled for Claude Code's, Codex's and OpenCode's two API keys (`confirmed` in `HARDEN_PROXY_KEYS`), each with the trust variables it needs set again for its process. Cursor's and Gemini's keys weren't checked (not in the image) and stay over the link. Claude Code's request through the rule is shown by its TLS trust and Anthropic's answer, not by an echo of the swapped value (Anthropic doesn't print it); Codex's and OpenCode's OpenAI requests showed the swapped value. **Cost**: three runs of one 1-vCPU sandbox, about 10 minutes of runs in all: at most about $0.03 at the iad1 rates (every vCPU busy throughout), against the Pro plan's monthly credit. **Clean-up**: after each run the script deleted the sandbox and listed none left with its label; then the project was deleted, `vercel project ls` showed no project of that name, and no temporary folder of the script was left.

**C9 and C10: what the owner's live pass checks** (not run: no live Vercel run in the session that built them; the steps are in PR #67's description). C9: a public link to a running preview opens through Vercel's `*.vercel.run` address; without the cookie the gate answers 401; the redirect strips the token; hot reload's WebSocket works through the gate; "Revoke link" makes the address stop answering (and `update({ ports: [] })` is confirmed by the routes); after a stop and a resume the old address doesn't answer; the token isn't in the server's log or the sandbox's files. C10: this computer → Vercel and back with a private repository (the push through the token at the proxy, the clone in the new sandbox, the brief, the old sandbox removed by the archive rule).

The original plan for it: `apps/server/scripts/harden-vercel-check.ts` (not in CI), run by the owner with their own token, against a throwaway project: prepare the snapshot; start a Fake session in a sandbox; measure the link's round trip and throughput (1,000 small frames, one 4 MiB `fs.read`); check `logs()` is live; run a terminal and the browser; stop and resume (journal and clone kept, runner restarted, session resumed); a forced run cap; Delete with and without unpushed work; the sweep; then grep the sandbox's env, the snapshot's files, the runner log and CodeHarden's logs and events for the token and the keys. With the owner's agreement, a second pass checks credential injection with a real CLI (does it trust the per-sandbox CA). It records the results in this document: round trip, plan detection, which managed image, whether list results return injected header values.

## 14. The owner's decisions (2026-11-28)

1. **API keys or subscription logins for Claude and Codex in cloud sandboxes?** **Decided by the owner (2026-11-28) for Claude:** the subscription token (`CLAUDE_CODE_OAUTH_TOKEN`) is the default when one is available, the API key the alternative, and the default when there is none (§9.2 says how "available" is found). Codex stays on API keys: no copied subscription logins until upstream's broker exists (rotating refresh tokens break copies). DESIGN §21's risk on subscription terms applies.
2. **Credential injection at Vercel's proxy?** **Decided by the owner (2026-11-28), as recommended:** **yes, for API keys once §13 confirms the CLIs trust the CA, and for the brokered GitHub token from the start** (git uses the system CA store, and the rule lives only for one operation); it keeps both out of the agent's reach, at the price of handing them to Vercel's sandbox policy. Until then, delivery over the link.
3. **Spending caps.** **Decided by the owner (2026-11-28), as recommended:** a **monthly cap per backend (default $20, Vercel Pro's included credit)** and a per-session hourly warning; at the cap no new sandboxes start and idle ones stop. Hobby needs none (it pauses itself).
4. **Public preview URLs.** **Decided by the owner (2026-11-28), as recommended:** **allow opt-in per preview, this computer only, behind the token gate**; off by default; never for factory or automation sessions.
5. **Switching a running session** (§8.3). **Decided by the owner (2026-11-28), as recommended:** **"next session" by default, plus the handoff**; no true move.
6. **Cloudflare's Worker** (§6). **Decided by the owner (2026-11-28), as recommended:** B if §13 shows Cloudflare Access passes WebSockets, else A (§6.2).
7. **Offer upstream** three general pieces this plan otherwise builds as fork-only workarounds (§11)? They are: `SandboxService` driving several backends (with `SandboxRef` as a union), so the fork needs no wrapper around it; a per-session "where it runs" field on the start request, so the picker uses upstream's field instead of a fork one; and env-only provider credential delivery (`runner.credentials`), so upstream's Docker and the fork's cloud backends share one mechanism. Each is something upstream's own phases 5–7 need anyway. If upstream merges them, later syncs bring them in and the fork deletes its duplicate instead of resolving conflicts against upstream's version. **Decided by the owner (2026-11-28), as recommended:** **yes**, as three small pull requests to `leonvanzyl/codeden`, prepared on branches by the fork and sent only with the owner's approval (outward-facing). If upstream declines one, the fork keeps its seam for it and nothing in this plan changes.
8. **Vercel plan.** **Decided by the owner (2026-11-28), as recommended:** **Pro for real use**; Hobby works for a trial with 45-minute runs.
9. **Outbound network by default** (§9.3). **Decided by the owner (2026-11-28), as recommended:** **restricted** (GitHub, package registries, provider APIs, added hosts), "Open internet" per project. It costs agents' general web access in sandboxes, a visible loss against a local session, in exchange for keeping a private repository from being sent anywhere.
10. **A GitHub App for narrower tokens and signed commits** (§9.5)? **Decided by the owner (2026-11-28), as recommended:** **later, on request**: it means creating and installing an app and holding its private key, and option A with injection already keeps the token out of the sandbox.

## 15. Phased plan

Each phase is one pull request into `harden`, well under 5,000 changed lines, written as an issue draft in **[codeharden-cloud-sandboxes-phases.md](codeharden-cloud-sandboxes-phases.md)**. C1–C5 need no account and no decision; everything testable runs in `pnpm test` with the Fake provider and the scripted fake driver, no network and no real timers.

| Phase | What | Depends on | Needs the owner |
|---|---|---|---|
| C1 | Neutral layer, contracts, wrapper, scripted fake backend | this plan | nothing |
| C2 | Settings › Sandboxes | C1 | nothing |
| C3 | "Runs on" picker | C2 | nothing |
| C4 | Lifecycle, live stats, compute ledger | C3 | nothing (question 3 decided) |
| C5 | Dev preview in sandboxes | C1 (C4) | nothing |
| C6 | Provider credentials, branch-only pushes, install scripts | C2 | nothing more (question 1 decided) |
| C7 | Vercel Sandbox backend, restricted egress | C4, C6 | a Vercel account and token for the manual check |
| C8 | GitHub token and API keys injected at Vercel's proxy | C7 | nothing more (question 2 decided) |
| C9 | Public preview URLs | C5, C7 | nothing more (question 4 decided) |
| C10 | Continue a running session elsewhere | C3 | nothing more (question 5 decided) |
| C11 | Cloudflare backend | C7 | a Workers Paid account and a deploy (question 6 decided) |

## 16. Sources

All read on 2026-11-28. No account was created, no credential used, no provider API called; the packages were downloaded from the npm registry and their type definitions read, nothing was installed or run.

**Vercel Sandbox**
- `@vercel/sandbox` **5.0.0** (npm `latest`, published 2026-11-25), type definitions: `dist/sandbox.d.ts` (create, get, fork, list, persistence, tags, ports, regions, usage getters, `update`, `delete`), `dist/session.d.ts` (`runCommand` with `stdin`, `detached`, `timeoutMs`; `openInteractive`; `extendTimeout`; `snapshot`; `activeCpuUsageMs`, `networkTransfer`), `dist/command.d.ts` (`writeStdin`, `closeStdin`, `logs`, `kill`, `wait`), `dist/api-client/api-client.d.ts` (`writeCommandStdin` with `offset`), `dist/network-policy.d.ts`, `dist/snapshot.d.ts`, `dist/constants.d.ts` (managed images, regions, stop reasons), `dist/utils/get-credentials.d.ts`, `dist/proxy.d.ts`.
- https://vercel.com/docs/sandbox · https://vercel.com/docs/sandbox/pricing · https://vercel.com/docs/sandbox/concepts/persistent-sandboxes · https://vercel.com/docs/sandbox/concepts/firewall · https://vercel.com/docs/sandbox/concepts/images · https://vercel.com/docs/sandbox/concepts/authentication · https://vercel.com/docs/sandbox/concepts/regions · https://vercel.com/docs/sandbox/concepts/security · https://vercel.com/docs/sandbox/lifecycle-webhooks · https://vercel.com/docs/sandbox/cli-reference · https://vercel.com/docs/sandbox/examples/expose-a-port · https://vercel.com/kb/guide/vercel-sandbox-duration-and-persistence · https://vercel.com/changelog/vercel-sandbox-can-now-run-for-up-to-24-hours

**Cloudflare**
- `@cloudflare/sandbox` **1.0.3** (npm `latest`), `dist/index.d.mts` (`Files`, `S3Mount`, `DirectoryBackup`); `@cloudflare/workers-types` **5.20261128.1**, `index.d.ts` (`Container`, `ContainerExecOptions`, `ExecProcess`, `ContainerStartupOptions`, `snapshotContainer`, `setInactivityTimeout`, `interceptOutboundHttp(s)`).
- https://developers.cloudflare.com/containers/api/durable-object-container/ · https://developers.cloudflare.com/sandbox/commands/open-a-terminal-in-the-browser/ · https://developers.cloudflare.com/sandbox/manage/list-sandboxes/ · https://developers.cloudflare.com/containers/guides/ssh/ · https://developers.cloudflare.com/sandbox/concepts/lifetime/ · https://developers.cloudflare.com/containers/faq/ · https://developers.cloudflare.com/sandbox/previews/ · https://developers.cloudflare.com/sandbox/commands/follow-a-background-process/ · https://developers.cloudflare.com/containers/pricing/ · https://developers.cloudflare.com/sandbox/concepts/security/ · https://developers.cloudflare.com/sandbox/reference/directory-backups/ · https://developers.cloudflare.com/containers/platform-details/limits/ · https://developers.cloudflare.com/changelog/product/containers/ · https://developers.cloudflare.com/containers/platform-details/architecture/ · https://developers.cloudflare.com/containers/guides/image-management/ · https://developers.cloudflare.com/sandbox/get-started/build-a-coding-agent-runner/ · https://developers.cloudflare.com/sandbox/sdk/migrate/changes-in-1-0/ · https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/ · https://developers.cloudflare.com/durable-objects/platform/pricing/ · https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-container-metrics/ · https://developers.cloudflare.com/containers/configuration/scheduling-policy/ · https://developers.cloudflare.com/containers/platform-details/placement/ · https://github.com/cloudflare/sandbox-sdk/releases

**CodeHarden and upstream**
- `docs/remote-runners.md`, `docs/agent-execution.md`, `docs/DESIGN.md` §3, §4.2, §15, §15.2; `packages/contracts/src/execution.ts`, `runners.ts`, `usage.ts`; `apps/server/src/execution/backend.ts`, `sandboxes.ts`; `apps/server/src/runner/transport-exec.ts`; `apps/server/src/services/secrets.ts`, `services/dev-preview/eligibility.ts`; `apps/web/src/routes/settings.tsx`, `components/composer/`; `scripts/harden/upstream-drift.test.mjs` (`CALL_SITES`), all at `harden` 4448078fc.

**Read again for C7 (2026-11-28):** `@vercel/sandbox` 5.0.0 (still npm `latest`), `dist/sandbox.d.ts`, `command.d.ts`, `session.d.ts`, `network-policy.d.ts`, `snapshot.d.ts`, `api-client/api-client.d.ts`, `constants.d.ts`, `utils/get-credentials.d.ts`, `utils/paginator.d.ts`; https://vercel.com/docs/sandbox/pricing (its regional table's data) · https://vercel.com/docs/sandbox/concepts/authentication · https://vercel.com/docs/accounts/access-tokens · https://vercel.com/docs/sandbox/concepts/firewall · https://vercel.com/docs/sandbox/concepts/persistent-sandboxes · https://vercel.com/docs/sandbox/concepts/regions · https://vercel.com/docs/sandbox/cli-reference · https://vercel.com/docs/cli/env · https://vercel.com/docs/cli/project; Vercel CLI 66.6.0's own help. The live check (§13) verified the link's round trip, live `logs()`, the images, that an unlisted host is refused, tags, delete keeping the runner snapshot.

**Read again for C8 (2026-11-28/29):** `@vercel/sandbox` 5.0.0, `dist/network-policy.d.ts`, `sandbox.d.ts` (`update`, `updateNetworkPolicy`, `currentSession`, the list's `injectionRules`), `session.d.ts` (`update`), `dist/utils/network-policy.js` (read-back), `dist/api-client/api-client.js` (the session's network-policy endpoint); https://vercel.com/docs/sandbox/concepts/firewall (updated 2026-09-16) · https://vercel.com/docs/sandbox/concepts/security; git's own trace of a clone (`GIT_TRACE_CURL`). C8's live check (§13) answered the injection questions below.

**Read again for C9 (2026-11-29):** `@vercel/sandbox` 5.0.0, `dist/sandbox.d.ts` and `sandbox.js` (`ports` at create, `update({ ports })`, `routes`, `domain`), `dist/session.js` (`domain`, `updateRoutes`), `dist/api-client/api-client.js` (`updateSandbox`), `dist/api-client/validators.js` (`SandboxRoute`, `UpdateSandboxResponse`); https://vercel.com/docs/sandbox/examples/expose-a-port · https://vercel.com/docs/sandbox/concepts/security · https://vercel.com/docs/sandbox/concepts/persistent-sandboxes (updated 2026-09-15) · https://vercel.com/docs/sandbox (updated 2026-09-22) · https://vercel.com/docs/sandbox/sdk-reference.

**Not verified** (each is a step of §13 or a phase's acceptance): the C9 port questions in §5 "Corrected in C9"; plan detection with an access token (an OIDC token can't read it); whether a Vercel token can be limited below a team; a real clone and push of a private repository with the token injected, and a real agent turn with an injected key (C8: fake values only, the owner's step); whether Cursor's and Gemini CLI's CLIs trust the per-sandbox CA; whether commits a user token makes through GitHub's API are marked verified; which managed image is the better base; on Cloudflare, Chromium and node-pty in the image, the deploy token's scopes, Cloudflare Access with WebSockets, and the year of the 1.0.x release dates.
