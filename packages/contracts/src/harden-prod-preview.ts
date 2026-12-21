import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * Prod preview (`docs/codeharden-prod-preview.md`): a session's worktree built as the real package
 * and run as a second instance of the app, on a port and a home of its own, beside the one in use.
 */

/**
 * The marker a commit carries when its server honours the preview variables below. The service
 * looks for this exact text in the approved commit's copy of this file before it builds: a commit
 * without it is refused, since its build would read the keychain whatever it is told, poll GitHub
 * and wake project managers for the projects it copied, or let its agents reach the starting
 * app's home unasked.
 */
export const HARDEN_PROD_PREVIEW_PROTOCOL = 7;

/** The marker's text as it appears in this file; what the service looks for. */
export const HARDEN_PROD_PREVIEW_MARKER = "export const HARDEN_PROD_PREVIEW_PROTOCOL = 7;";

/**
 * Whether a preview's home may be a copy of your setup, with or without your stored credentials,
 * in this version. Off: the copy is still under review. Fixed in code; no setting, variable,
 * request or stored choice turns it on. The server refuses a copy, a start with credentials,
 * switching the credentials option on and reusing a home kept from an earlier copy; the web app
 * doesn't offer them.
 */
export const HARDEN_PROD_PREVIEW_COPY_AVAILABLE = false;

/** What the app says where a copy of your setup would be offered. */
export const PROD_PREVIEW_COPY_UNAVAILABLE =
  "A copy of your setup (with or without your stored credentials) isn't available in this version: it is still under review. Use an empty home.";

/** Where the marker lives, relative to a checkout of the workspace. */
export const HARDEN_PROD_PREVIEW_MARKER_FILE = "packages/contracts/src/harden-prod-preview.ts";

/*
 * The preview's variables start with `CODEDEN_`: the preview's own server reads them, and
 * everything it starts in turn (agents, terminals, dev previews, its runner's tools) never gets
 * them, since agent environments drop every `CODEDEN_` variable.
 */

/**
 * Which secrets a preview's server may use: `none` (an in-memory store, nothing read or written
 * in the keychain) or `read:<mark>` (the installed home's entries, read only; `default` for the
 * installed app's default home).
 */
export const HARDEN_PREVIEW_SECRETS_ENV = "CODEDEN_HARDEN_PREVIEW_SECRETS";

/**
 * The process id of the app that started a prod preview. The preview's server watches it and
 * shuts itself down (with its runner) when that app is gone, so a crash leaves no preview behind.
 */
export const HARDEN_PREVIEW_PARENT_ENV = "CODEDEN_HARDEN_PREVIEW_PARENT";

/**
 * A preview's own id (12 hex digits): set for every preview, it marks the server as one, and
 * gives its Docker runner image a tag of its own so it never replaces the installed app's.
 */
export const HARDEN_PREVIEW_ID_ENV = "CODEDEN_HARDEN_PREVIEW_ID";

/** The preview's own home, where it keeps which projects may work from GitHub by themselves. */
export const HARDEN_PREVIEW_HOME_ENV = "CODEDEN_HARDEN_PREVIEW_HOME";

/**
 * The home of the app that started the preview (the installed app's). The preview's approval
 * guard covers it as it covers the preview's own home, so an agent in the preview is asked about
 * before it reads or writes anything there (its install token, runner lock, database), at every
 * level. The preview's own home is inside it; the preview's sessions' worktrees stay theirs.
 */
export const HARDEN_PREVIEW_APP_HOME_ENV = "CODEDEN_HARDEN_PREVIEW_APP_HOME";

/**
 * Inside a prod preview (`GET /api/harden/prod-preview/instance`): whether this server is one,
 * and for each project whether automatic work from GitHub is on there. Off for every project
 * until a person switches it on in the preview: while off, the preview doesn't poll the project's
 * GitHub and doesn't wake or start its project manager (Sync now still fetches once).
 */
export const ProdPreviewInstance = z.object({
  preview: z.boolean(),
  projects: z.array(z.object({ projectId: Id, name: z.string(), automatic: z.boolean() })),
  remote: z.boolean(),
});
export type ProdPreviewInstance = z.infer<typeof ProdPreviewInstance>;

/**
 * `POST /api/harden/prod-preview/projects/:id/confirm-repository` (this computer only): a person
 * confirmed, in a dialog on the screen, that the project's new repository is the one its prod
 * previews count changes from.
 */
export const ProdPreviewRepositoryConfirmed = z.object({ confirmed: z.literal(true) });
export type ProdPreviewRepositoryConfirmed = z.infer<typeof ProdPreviewRepositoryConfirmed>;

/** `PUT …/instance/projects/:id` (this computer only). */
export const SetProdPreviewProjectRequest = z.object({ automatic: z.boolean() });
export type SetProdPreviewProjectRequest = z.infer<typeof SetProdPreviewProjectRequest>;

/**
 * Files a branch may not change without the second, named acknowledgement before it runs with
 * your credentials, besides the project's protected paths and the always-protected ones. What
 * keeps a preview apart and what handles credentials is spread through every app and package
 * (the approval check and what decides whether it is asked, the holds on automatic work and all
 * that starts work, the migrations the copy runs, the preview's own UI, which could answer its
 * own approval asks), so the rule is simple: anything under `apps/`, `packages/` or `scripts/`,
 * and any build, dependency or configuration file (a pattern without a slash matches that name
 * in any folder). What is left is documentation and notes.
 */
export const PROD_PREVIEW_SENSITIVE_GLOBS = [
  "apps/**",
  "packages/**",
  "scripts/**",
  "*.json",
  "*.jsonc",
  "*.yaml",
  "*.yml",
  "*.toml",
  "*.ts",
  "*.mts",
  "*.cts",
  "*.js",
  "*.mjs",
  "*.cjs",
  "*.lock",
  "*.lockb",
  ".npmrc",
  ".yarnrc",
  ".pnpmfile.cjs",
  ".nvmrc",
  ".node-version",
  ".tool-versions",
  ".env*",
];

/** The value for a preview without credentials. */
export const HARDEN_PREVIEW_SECRETS_NONE = "none";

/** `read:default` or `read:<12 hex digits>`: the home whose entries the preview may read. */
export const HardenPreviewSecretsRead = z.string().regex(/^read:(default|[a-f0-9]{12})$/);

/** The ports prod previews are given, first free one first. Outside the app's own and Dev preview's. */
export const PROD_PREVIEW_PORTS = { from: 43300, to: 43349 } as const;

/** At most this many prod previews build, start or run at once, per app (not per computer). */
export const PROD_PREVIEW_MAX = 2;

/** The lines a prod preview keeps of its output (in memory only). */
export const PROD_PREVIEW_LOG_LINES = 2_000;

/** The lines shown under a failed step. */
export const PROD_PREVIEW_TAIL_LINES = 12;

/** The fixed commands, as the dialog shows them (`<home>` and `<port>` filled in at the start). */
export const PROD_PREVIEW_COMMANDS = {
  install: "pnpm install --frozen-lockfile",
  build: "pnpm build",
  start: "node apps/cli/dist/cli.js --home <home> --port <port> --no-open",
} as const;

/**
 * How the preview's home is filled: `empty` (a new home, nothing of yours), `copy` (a copy of the
 * installed home's projects and settings) or `kept` (the home kept from this session's last run).
 */
export const ProdPreviewHomeMode = z.enum(["empty", "copy", "kept"]);
export type ProdPreviewHomeMode = z.infer<typeof ProdPreviewHomeMode>;

/** `home`: the preview's home is made (and for a copy, filled); then the three commands. */
export const ProdPreviewStepName = z.enum(["home", "install", "build", "start"]);
export type ProdPreviewStepName = z.infer<typeof ProdPreviewStepName>;

export const ProdPreviewStepStatus = z.enum(["waiting", "running", "done", "failed", "skipped"]);
export type ProdPreviewStepStatus = z.infer<typeof ProdPreviewStepStatus>;

/** One step of a start, as the strip and its details show it. */
export const ProdPreviewStep = z.object({
  name: ProdPreviewStepName,
  /** The command as it runs, the app's own text. */
  command: z.string(),
  status: ProdPreviewStepStatus,
  startedAt: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
  exitCode: z.int().nullable(),
});
export type ProdPreviewStep = z.infer<typeof ProdPreviewStep>;

/**
 * `off`: none. `building`: install or build runs. `starting`: the built app was started and
 * doesn't answer yet. `running`: it answers. `stopping`: being stopped. `failed`: a step failed or
 * it never came up (`message` says which). `stopped`: it ran and ended by itself.
 */
export const ProdPreviewStatus = z.enum([
  "off",
  "building",
  "starting",
  "running",
  "stopping",
  "stopped",
  "failed",
]);
export type ProdPreviewStatus = z.infer<typeof ProdPreviewStatus>;

/** A session's prod preview, as the strip and the Dev Servers page show it. */
export const ProdPreviewState = z.object({
  sessionId: Id,
  /** Null for a session without a project (the orchestrator), which is never offered one. */
  projectId: Id.nullable(),
  status: ProdPreviewStatus,
  steps: z.array(ProdPreviewStep),
  homeMode: ProdPreviewHomeMode.nullable(),
  /** It was started with the credentials tick. */
  credentials: z.boolean(),
  port: z.int().nullable(),
  /** `http://127.0.0.1:<port>`, once it answers; never with a token (`/link` gives that). */
  url: z.string().nullable(),
  /** What it reports at `/api/health`, e.g. `2026.1201.0930 (from source)`. */
  version: z.string().nullable(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  startedAt: Timestamp.nullable(),
  message: z.string().nullable(),
  /** The last lines of output, under a failed or stopped preview. */
  logTail: z.array(z.string()),
  /** A home kept from the last run: where, its mode, and when it was made. */
  keptHome: z.object({ path: z.string(), mode: ProdPreviewHomeMode, at: Timestamp }).nullable(),
  /**
   * The session works on a checkout of this app's own repository, so the strip shows the switch.
   * For any other project nothing is shown.
   */
  offered: z.boolean(),
  /** Why the switch can't be switched on here, or null. */
  unavailable: z.string().nullable(),
  /** The request came from another device: it sees and stops, never starts. */
  remote: z.boolean(),
});
export type ProdPreviewState = z.infer<typeof ProdPreviewState>;

/** How the built branch's migrations compare with a database's (`docs/codeharden-prod-preview.md`). */
export const ProdPreviewMigrations = z.enum(["same", "ahead", "behind", "forked", "unknown"]);
export type ProdPreviewMigrations = z.infer<typeof ProdPreviewMigrations>;

/** Whether a home mode can be used, and what the dialog says about it. */
export const ProdPreviewOption = z.object({
  available: z.boolean(),
  /** Why it can't be used; null when it can. */
  reason: z.string().nullable(),
  /** What to know when it is used (migrated forward, sandbox spend not counted). */
  notes: z.array(z.string()),
});
export type ProdPreviewOption = z.infer<typeof ProdPreviewOption>;

/** What the confirmation shows before a start: `GET /api/harden/prod-preview/sessions/:id/plan`. */
export const ProdPreviewPlan = z.object({
  sessionId: Id,
  /** Why it can't start at all, or null. */
  refusal: z.string().nullable(),
  commands: z.array(z.object({ name: ProdPreviewStepName, command: z.string() })),
  cwd: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  /** The base branch: the recorded repository's default branch; null without a record. */
  defaultBranch: z.string().nullable(),
  /**
   * The base branch's commit the changes are counted from, resolved now from the project's
   * GitHub repository as the app recorded it (`remote`; never the worktree's git config, which
   * an agent can change); null when it couldn't be (no recorded repository, or `originMismatch`).
   * `local` is no longer given; kept so older plans parse.
   */
  baseCommit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  baseFrom: z.enum(["remote", "local"]).nullable(),
  /** The repository the base is read from (`owner/repo`), as the app recorded it; null: none. */
  baseRepository: z.string().nullable().default(null),
  /**
   * The worktree's `origin` isn't the recorded repository: what the branch changes can't be told,
   * and the credentials option is refused.
   */
  originMismatch: z.boolean().default(false),
  /**
   * The project's recorded repository isn't the one it was first recorded with, nor one a person
   * confirmed on this computer (the record follows the folder's `origin` when the app checks the
   * project again): what the branch changes can't be told, and the credentials option is refused.
   */
  repositoryChanged: z.boolean().default(false),
  /** The session's project, for confirming its new repository (`repositoryChanged`). */
  projectId: Id.nullable().default(null),
  /** The repository (`owner/repo`) the project was first recorded with; null: none. */
  firstRepository: z.string().nullable().default(null),
  /** Files the head commit changes from the base commit; null: unknown. Uncommitted work isn't built. */
  changedFiles: z.int().nonnegative().nullable(),
  /** Protected paths among them; null: what changed couldn't be told. */
  protectedChanged: z.array(z.string()).nullable(),
  port: z.int().nullable(),
  home: z.string(),
  migrations: ProdPreviewMigrations,
  empty: ProdPreviewOption,
  copy: ProdPreviewOption,
  kept: ProdPreviewOption,
  /** Whether the credentials tick can be offered at all (within Copy). */
  credentials: ProdPreviewOption,
});
export type ProdPreviewPlan = z.infer<typeof ProdPreviewPlan>;

/** `POST /api/harden/prod-preview/sessions/:id/start`: only the confirmation sends it. */
export const StartProdPreviewRequest = z.object({
  confirm: z.literal(true),
  homeMode: ProdPreviewHomeMode,
  /** The credentials tick, asked every time; only with `copy`. */
  credentials: z.boolean(),
  /** The second, named acknowledgement for protected paths. */
  acknowledgeProtected: z.boolean(),
  /** The commit the dialog showed: exactly this commit is built; a moved branch is refused. */
  head: z.string().regex(/^[0-9a-f]{40}$/),
  /** The base commit the dialog counted the changes from (the plan's `baseCommit`). */
  baseCommit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
});
export type StartProdPreviewRequest = z.infer<typeof StartProdPreviewRequest>;

/**
 * `GET|PUT /api/harden/prod-preview/settings` (`PUT` on this computer only): whether the
 * credentials option is offered at all. Off until a person switches it on in Settings › Dev
 * previews, after reading why (`docs/codeharden-prod-preview.md`, "The credentials option").
 */
export const ProdPreviewSettings = z.object({ credentialsOption: z.boolean() });
export type ProdPreviewSettings = z.infer<typeof ProdPreviewSettings>;

/** `POST /api/harden/prod-preview/sessions/:id/stop`. A copy with credentials is always deleted. */
export const StopProdPreviewRequest = z.object({ deleteHome: z.boolean() });
export type StopProdPreviewRequest = z.infer<typeof StopProdPreviewRequest>;

/** `GET …/sessions/:id/log`: the output since the last start. */
export const ProdPreviewLog = z.object({ sessionId: Id, lines: z.array(z.string()) });
export type ProdPreviewLog = z.infer<typeof ProdPreviewLog>;

/** `GET /api/harden/prod-preview`: every prod preview that isn't off (the Dev Servers page). */
export const ProdPreviewList = z.object({
  previews: z.array(ProdPreviewState),
  max: z.int().positive(),
  remote: z.boolean(),
});
export type ProdPreviewList = z.infer<typeof ProdPreviewList>;

/** `POST …/sessions/:id/link` (this computer only): the address with the preview's install token. */
export const ProdPreviewLink = z.object({ url: z.string() });
export type ProdPreviewLink = z.infer<typeof ProdPreviewLink>;

/** `NoticeItem.code` of the timeline's record of a start with credentials. */
export const HARDEN_PROD_PREVIEW_NOTICE = "harden_prod_preview";

/** The notice's `data`: what was run with your credentials. No path, token or value. */
export const ProdPreviewCredentialsRecord = z.object({
  event: z.literal("credentials_start"),
  at: Timestamp,
  /** Always `this_computer`: a start from another device is refused. */
  from: z.literal("this_computer"),
  branch: z.string().nullable(),
  head: z.string(),
  changedFiles: z.int().nonnegative().nullable(),
  protectedAcknowledged: z.boolean(),
});
export type ProdPreviewCredentialsRecord = z.infer<typeof ProdPreviewCredentialsRecord>;
