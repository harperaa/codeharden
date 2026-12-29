import { z } from "zod";
import { Id, Timestamp } from "./common";
import { BackendStatus, ProjectExecutionBackend } from "./execution";
import { HARDEN_PACKAGE_NAME, HARDEN_PRODUCT_NAME } from "./harden-channel";
import { CloudBackendId, CloudCapabilities, CloudSandboxState } from "./harden-sandboxes";
import { HardenPolicyApplied } from "./harden-sandboxes-proxy";
import {
  CloudBackendSettings,
  CloudCredentialField,
  CloudRunnerSnapshot,
  HardenSandboxProjectSettings,
} from "./harden-sandboxes-settings";
import { CloudSetupGuide } from "./harden-sandboxes-setup";
import { CloudAccountPlan, CloudBackendStatus } from "./harden-sandboxes-status";
import { HardenBackendSpend, HardenLedgerStatus } from "./harden-sandboxes-usage";
import { WorktreeCleanupOutcome } from "./orchestration-api";

/**
 * `/api/harden/sandboxes/*`, the Sandboxes page's API (`docs/codeharden-cloud-sandboxes.md` §7).
 * Credentials, turning a backend on and its network settings are changed from this computer
 * only; another device sees everything and can stop and delete sandboxes. No response ever
 * holds a credential's value, only whether it is set.
 */

/** A credential a backend asks for, and whether the keychain holds it. */
export const HardenSandboxCredentialView = CloudCredentialField.extend({ set: z.boolean() });
export type HardenSandboxCredentialView = z.infer<typeof HardenSandboxCredentialView>;

/** One cloud backend this server can drive, as the page shows it. */
export const HardenSandboxBackendInfo = z.object({
  backend: CloudBackendId,
  /** Its name on the page, e.g. "Vercel Sandbox". */
  label: z.string().min(1),
  /** One line about it under the name. */
  description: z.string().nullable(),
  capabilities: CloudCapabilities,
  credentials: z.array(HardenSandboxCredentialView),
  settings: CloudBackendSettings,
  /** The runner images it prepared, newest first. */
  snapshots: z.array(CloudRunnerSnapshot),
  /** How to set it up, step by step; absent or null when it needs no guide. */
  setupGuide: CloudSetupGuide.nullable().optional(),
});
export type HardenSandboxBackendInfo = z.infer<typeof HardenSandboxBackendInfo>;

/** A place a session can run, offered as the default for new sessions. */
export const HardenSandboxPlaceChoice = z.object({
  backend: ProjectExecutionBackend,
  label: z.string().min(1),
});
export type HardenSandboxPlaceChoice = z.infer<typeof HardenSandboxPlaceChoice>;

/** A project and its overrides, for the page's per-project list. */
export const HardenSandboxProjectView = z.object({
  projectId: Id,
  name: z.string(),
  settings: HardenSandboxProjectSettings,
});
export type HardenSandboxProjectView = z.infer<typeof HardenSandboxProjectView>;

/** `GET /api/harden/sandboxes/settings` (and the answer of every change to them). */
export const HardenSandboxesSettingsView = z.object({
  /** The request came from another device: the page shows what only this computer changes. */
  remote: z.boolean(),
  /** Where credentials are kept: the OS keychain, or memory until the server stops. */
  keychain: z.enum(["keyring", "memory"]),
  defaultBackend: ProjectExecutionBackend,
  /** What `defaultBackend` can be: this computer, Docker and each cloud backend here. */
  defaultChoices: z.array(HardenSandboxPlaceChoice),
  backends: z.array(HardenSandboxBackendInfo),
  /** The projects that aren't archived, with their overrides. */
  projects: z.array(HardenSandboxProjectView),
  /**
   * After a save that changed a network (C8): what it did to the sandboxes it applies to
   * (backends whose policy changes live). Absent otherwise.
   */
  applied: HardenPolicyApplied.optional(),
});
export type HardenSandboxesSettingsView = z.infer<typeof HardenSandboxesSettingsView>;

/** `PUT /api/harden/sandboxes/settings/credentials/:key`: the value, which is never shown back. */
export const SetHardenSandboxCredential = z.object({ value: z.string().trim().min(1).max(10_000) });
export type SetHardenSandboxCredential = z.infer<typeof SetHardenSandboxCredential>;

/**
 * Where a cloud backend stands, as the page's badge shows it:
 * - `off`: turned off on this page;
 * - `not_set_up`: a credential it needs isn't set;
 * - `available`: the last check reached it and it can be used;
 * - `signed_out`: the last check found its credentials refused;
 * - `failed`: the last check failed for another reason (`status.reason` says which).
 * A backend that is on and set up is checked before its state is first shown.
 */
export const HardenSandboxBackendState = z.enum([
  "off",
  "not_set_up",
  "available",
  "signed_out",
  "failed",
]);
export type HardenSandboxBackendState = z.infer<typeof HardenSandboxBackendState>;

/** One cloud backend's state, with the status behind it. */
export const HardenSandboxBackendStatus = z.object({
  backend: CloudBackendId,
  state: HardenSandboxBackendState,
  status: CloudBackendStatus,
  /** When the backend was last checked (`driver.test`); null when it wasn't yet. */
  testedAt: Timestamp.nullable(),
  /** This month's spending against its cap (absent from a server before phase C4). */
  spend: HardenBackendSpend.optional(),
  /** Its sandboxes running now, and how many may run at once. */
  running: z.int().nonnegative().optional(),
  /**
   * The account's plan, for a backend whose plan changes what is counted or allowed; absent or
   * null for one where it doesn't (or a server before it was kept).
   */
  plan: CloudAccountPlan.nullable().optional(),
});
export type HardenSandboxBackendStatus = z.infer<typeof HardenSandboxBackendStatus>;

/** Upstream's Docker backend as the page shows it: its detect, and its fixed limits. */
export const HardenDockerStatus = z.object({
  status: BackendStatus,
  /** CPU and memory every container gets (upstream's fixed limits). */
  limits: z.object({ cpus: z.number().positive(), memoryMb: z.int().positive() }),
  /** Docker has no outbound network control here: the page says "Not available". */
  networkPolicy: CloudCapabilities.shape.networkPolicy,
});
export type HardenDockerStatus = z.infer<typeof HardenDockerStatus>;

/** `GET /api/harden/sandboxes/status`. */
export const HardenSandboxesStatus = z.object({
  docker: HardenDockerStatus,
  backends: z.array(HardenSandboxBackendStatus),
  /** Whether the compute ledger can be read (absent from a server before phase C4). */
  ledger: HardenLedgerStatus.optional(),
});
export type HardenSandboxesStatus = z.infer<typeof HardenSandboxesStatus>;

/** `POST /api/harden/sandboxes/test`: check one backend now (no sandbox made, nothing billed). */
export const TestHardenSandboxBackend = z.object({ backend: CloudBackendId });
export type TestHardenSandboxBackend = z.infer<typeof TestHardenSandboxBackend>;

/**
 * Where a backend's runner image or snapshot preparation stands (§5.4): `idle` (none since the
 * server started), `running`, `done`, `failed`. A session's first start prepares too, and shows
 * here the same way.
 */
export const HardenPrepareState = z.enum(["idle", "running", "done", "failed"]);
export type HardenPrepareState = z.infer<typeof HardenPrepareState>;

/**
 * The kind of build serving the page: the npm package, the desktop app, or a development
 * checkout (`pnpm dev` and the like, from the repository).
 */
export const HardenServingBuild = z.enum(["package", "desktop", "checkout"]);
export type HardenServingBuild = z.infer<typeof HardenServingBuild>;

/** A build as the page and the server's messages name it ("the … desktop app 2026.1201.1514"). */
export function hardenServingBuildLabel(build: HardenServingBuild, version: string): string {
  switch (build) {
    case "checkout":
      return `a development checkout of ${version}`;
    case "desktop":
      return `the ${HARDEN_PRODUCT_NAME} desktop app ${version}`;
    case "package":
      return `the ${HARDEN_PACKAGE_NAME} npm package ${version}`;
  }
}

/** `GET /api/harden/sandboxes/prepare?backend=` and the answer of `POST …/prepare`. */
export const HardenPrepareStatus = z.object({
  backend: CloudBackendId,
  state: HardenPrepareState,
  /** Its progress lines, oldest first (the last 100), safe to show: never a credential. */
  lines: z.array(z.string().max(300)).max(100),
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
  /** Why it failed, safe to show. */
  error: z.string().max(1000).nullable(),
  /** The provider's id of what it made (or found ready). */
  image: z.string().max(200).nullable(),
  /**
   * Which build of the app serves this page, and its version: a runner image is made from that
   * build's runner bundle. The npm package and the desktop app share a home and a port, so the
   * page may be served by the other one (absent from older servers).
   */
  servedBy: z.object({ build: HardenServingBuild, version: z.string().max(40) }).optional(),
  /**
   * Why this build can't prepare a runner image (it has no runner bundle), safe to show; null
   * when it can. Read before anyone presses Prepare (absent from older servers).
   */
  blocked: z.string().max(1000).nullable().optional(),
});
export type HardenPrepareStatus = z.infer<typeof HardenPrepareStatus>;

/** `POST /api/harden/sandboxes/prepare`: prepare (or check) a backend's runner image now. */
export const PrepareHardenSandboxBackend = z.object({ backend: CloudBackendId });
export type PrepareHardenSandboxBackend = z.infer<typeof PrepareHardenSandboxBackend>;

/** A sandbox's state on the page: a cloud state, or `unknown` (Docker reports another). */
export const HardenLiveSandboxState = z.enum([...CloudSandboxState.options, "unknown"]);
export type HardenLiveSandboxState = z.infer<typeof HardenLiveSandboxState>;

/** One sandbox of this install, on Docker or a cloud backend (the page's live list). */
export const HardenLiveSandbox = z.object({
  backend: ProjectExecutionBackend.exclude(["local"]),
  backendLabel: z.string().min(1),
  /** The provider's name for it (a container's name on Docker). */
  name: z.string().min(1),
  state: HardenLiveSandboxState,
  sessionId: Id.nullable(),
  /** The session's title, or its purpose; null when it has none or is gone. */
  sessionTitle: z.string().nullable(),
  projectId: Id.nullable(),
  projectName: z.string().nullable(),
  /** Its session has a turn running now. */
  busy: z.boolean(),
  /** No live session uses it: its session is archived or gone, or it has no runner record. */
  orphan: z.boolean(),
  createdAt: Timestamp.nullable(),
  /** When the provider ends its current run; null without a cap or when it isn't running. */
  runExpiresAt: Timestamp.nullable(),
  /** What it cost so far: the compute ledger's rows for it, else the provider's figure. */
  costUsd: z.number().nonnegative().nullable(),
  costSource: z.enum(["estimated", "reported"]).nullable(),
  version: z.string().nullable(),
  /** When its current run started; null when it isn't running. */
  runStartedAt: Timestamp.nullable().default(null),
  /** Its runs' wall time and active CPU so far, from the compute ledger; null when unknown. */
  wallMs: z.int().nonnegative().nullable().default(null),
  activeCpuMs: z.int().nonnegative().nullable().default(null),
  /** Why the lifecycle stopped it last (idle, the spending cap, a run cap); null otherwise. */
  stoppedBecause: z.string().nullable().default(null),
  /** Its backend keeps its runner's output, which the page shows on demand (C8). */
  runnerLog: z.boolean().default(false),
  /**
   * It must stop and its stop isn't confirmed yet (final review, I-B): a credential rule at the
   * provider's proxy (or a public link's port) couldn't be confirmed removed, so it is stopped,
   * and the stop is tried again every minute until the provider reports it stopped. Until then
   * nothing is linked to it, resumed or sent through its rules. Absent or null otherwise.
   */
  mustStop: z
    .object({ reason: z.string().max(2000), since: Timestamp, attempts: z.int().nonnegative() })
    .nullable()
    .optional(),
  /**
   * It carries this install's label but the server's book of the sandboxes it made couldn't be
   * read, so it is treated as this install's (counted against its caps, stopped when no live
   * session uses it, and deleted with its disk when it also carries the sign-in test's project
   * label) rather than ignored (final review, minor 7). Absent: false.
   */
  suspect: z.boolean().optional(),
});
export type HardenLiveSandbox = z.infer<typeof HardenLiveSandbox>;

/** A backend whose sandboxes couldn't be listed, and why (safe to show). */
export const HardenSandboxListProblem = z.object({
  backendLabel: z.string().min(1),
  message: z.string().min(1),
});
export type HardenSandboxListProblem = z.infer<typeof HardenSandboxListProblem>;

/**
 * The record of sandboxes that must stop (`must-stop.json`) when it can't be trusted (final review
 * of the fixes, minor 1). `unreadable`: the file couldn't be read, so every sandbox of this
 * install is treated as one that must stop (no link, resume, wake or operation; the minute tick
 * stops every sandbox the server's records name) until a person repairs it on this computer.
 * `repaired`: the file was set aside (`setAsideAs`, never deleted) and each backend's sandboxes
 * stay refused until a tick confirms every recorded one stopped or gone.
 */
export const HardenMustStopBookState = z.object({
  state: z.enum(["unreadable", "repaired"]),
  /** When the server found the file unreadable. */
  since: Timestamp,
  /** The name the unreadable file was set aside under (no folder), once repaired. */
  setAsideAs: z.string().max(300).nullable(),
});
export type HardenMustStopBookState = z.infer<typeof HardenMustStopBookState>;

/** `POST /api/harden/sandboxes/must-stop/repair` (this computer only): the book's state after. */
export const HardenMustStopRepairResult = z.object({
  book: HardenMustStopBookState.nullable(),
});
export type HardenMustStopRepairResult = z.infer<typeof HardenMustStopRepairResult>;

/** `GET /api/harden/sandboxes/sandboxes` (and the answer of a stop). */
export const HardenLiveSandboxes = z.object({
  remote: z.boolean(),
  sandboxes: z.array(HardenLiveSandbox),
  problems: z.array(HardenSandboxListProblem),
  /**
   * Backends whose book of made sandboxes couldn't be read (final review, minor 7), with when
   * that was found: their labelled sandboxes are treated as this install's until each is gone or
   * known again from the server's own records. Absent: none.
   */
  unreadableBooks: z
    .array(z.object({ backendLabel: z.string().min(1), since: Timestamp }))
    .max(16)
    .optional(),
  /** The must-stop record can't be trusted (`HardenMustStopBookState`). Absent: it reads fine. */
  mustStopBook: HardenMustStopBookState.optional(),
});
export type HardenLiveSandboxes = z.infer<typeof HardenLiveSandboxes>;

/** `POST /api/harden/sandboxes/sandboxes/:name/stop`: which backend the sandbox is on. */
export const StopHardenSandbox = z.object({ backend: HardenLiveSandbox.shape.backend });
export type StopHardenSandbox = z.infer<typeof StopHardenSandbox>;

/**
 * `POST /api/harden/sandboxes/sandboxes/:name/delete`, by upstream's archive rule: a sandbox
 * whose clone holds work that isn't pushed, or that can't be checked, is kept unless `force`.
 */
export const DeleteHardenSandbox = StopHardenSandbox.extend({ force: z.boolean().default(false) });
export type DeleteHardenSandbox = z.infer<typeof DeleteHardenSandbox>;

/** What a delete did: upstream's archive outcome and message (`kept_changes`, `removed`, …). */
export const DeleteHardenSandboxResult = WorktreeCleanupOutcome;
export type DeleteHardenSandboxResult = z.infer<typeof DeleteHardenSandboxResult>;
