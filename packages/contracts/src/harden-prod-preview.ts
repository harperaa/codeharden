import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * Prod preview (`docs/codeharden-prod-preview.md`): a session's worktree built as the real package
 * and run as a second instance of the app, on a port and a home of its own, beside the one in use.
 */

/**
 * The marker a branch's code carries when its server honours `CODEHARDEN_PREVIEW_SECRETS`. The
 * service looks for this exact text in the worktree's copy of this file before it builds: a
 * branch without it is refused, since its build would read the keychain whatever it is told.
 */
export const HARDEN_PROD_PREVIEW_PROTOCOL = 1;

/** The marker's text as it appears in this file; what the service looks for. */
export const HARDEN_PROD_PREVIEW_MARKER = "export const HARDEN_PROD_PREVIEW_PROTOCOL = 1;";

/** Where the marker lives, relative to a checkout of the workspace. */
export const HARDEN_PROD_PREVIEW_MARKER_FILE = "packages/contracts/src/harden-prod-preview.ts";

/**
 * The environment variable that tells a preview's server which secrets it may use: `none` (an
 * in-memory store, nothing read or written in the keychain) or `read:<mark>` (the installed
 * home's entries, read only; `default` for the installed app's default home).
 */
export const HARDEN_PREVIEW_SECRETS_ENV = "CODEHARDEN_PREVIEW_SECRETS";

/**
 * The process id of the app that started a prod preview. The preview's server watches it and
 * shuts itself down (with its runner) when that app is gone, so a crash leaves no preview behind.
 */
export const HARDEN_PREVIEW_PARENT_ENV = "CODEHARDEN_PREVIEW_PARENT";

/** The value for a preview without credentials. */
export const HARDEN_PREVIEW_SECRETS_NONE = "none";

/** `read:default` or `read:<12 hex digits>`: the home whose entries the preview may read. */
export const HardenPreviewSecretsRead = z.string().regex(/^read:(default|[a-f0-9]{12})$/);

/** The ports prod previews are given, first free one first. Outside the app's own and Dev preview's. */
export const PROD_PREVIEW_PORTS = { from: 43300, to: 43349 } as const;

/** At most this many prod previews build, start or run at once on the computer. */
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
  defaultBranch: z.string().nullable(),
  /** Files that differ from the default branch (committed, uncommitted and new); null: unknown. */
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
  /** The head the dialog showed; a moved branch is refused. */
  head: z.string().regex(/^[0-9a-f]{40}$/),
});
export type StartProdPreviewRequest = z.infer<typeof StartProdPreviewRequest>;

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
