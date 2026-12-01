import { z } from "zod";
import { Id, ProviderId, Role, Timestamp } from "./common";
import { ProjectExecutionBackend } from "./execution";
import { CloudCapabilities, CloudSandboxState, SandboxSize } from "./harden-sandboxes";
import { HardenRepoProtection } from "./harden-sandboxes-protection";
import { SandboxNetworkMode } from "./harden-sandboxes-settings";
import { CloudBackendStatusCode } from "./harden-sandboxes-status";

/**
 * The "Runs on" picker (`docs/codeharden-cloud-sandboxes.md` §8): every place a session can run,
 * whether it can run there now and why not, and where a running session runs. The picker reads
 * these and the capabilities in them, never a backend id.
 */

/**
 * Why a place can or can't be chosen: a backend's status code (upstream's and the cloud
 * backends'), plus
 * - `needs_credentials`: the session's provider has no sign-in that reaches a sandbox there;
 * - `role_locked`: the orchestrator and PMs run on this computer only;
 * - `cap_reached`: as many of the backend's sandboxes run as its cap allows; the place can still
 *   be chosen, and the start waits for one to stop;
 * - `spending_cap`: the backend's monthly spending cap is reached, or its spending can't be
 *   counted (the compute ledger can't be read, or the backend has no price): no new sandbox
 *   starts there until the next month, a higher cap or a readable ledger.
 */
export const HardenPlacementCode = z.enum([
  ...CloudBackendStatusCode.options,
  "needs_credentials",
  "role_locked",
  "cap_reached",
  "spending_cap",
]);
export type HardenPlacementCode = z.infer<typeof HardenPlacementCode>;

/** What kind of place it is, for its icon and wording: this computer, a container on it, a cloud. */
export const HardenPlacementWhere = z.enum(["this-computer", "container", "cloud"]);
export type HardenPlacementWhere = z.infer<typeof HardenPlacementWhere>;

/** The page a place's fix is on: Settings › Sandboxes, or the project's settings. */
export const HardenPlacementFixPage = z.enum(["sandboxes", "project"]);
export type HardenPlacementFixPage = z.infer<typeof HardenPlacementFixPage>;

/** One place a new session can run, as the picker lists it. */
export const HardenPlacement = z.object({
  backend: ProjectExecutionBackend,
  /** Its name in the picker: "This computer", "Docker", the cloud backend's label. */
  label: z.string().min(1),
  where: HardenPlacementWhere,
  /** It can be chosen. False: it is listed, disabled, with `reason`. */
  available: z.boolean(),
  code: HardenPlacementCode,
  /** Why it can't be chosen, or a note about choosing it (`cap_reached`); null when neither. */
  reason: z.string().nullable(),
  /** What the user can do about it; null when there is nothing to do. */
  fix: z.string().nullable(),
  /** Where that fix is done, for the link; null when it isn't on a page of the app. */
  fixPage: HardenPlacementFixPage.nullable(),
  /** A new sandbox's region there; null on this computer and where there is no choice. */
  region: z.string().nullable(),
  /** A new sandbox's size there; null on this computer. */
  size: SandboxSize.nullable(),
  /** What the cloud backend can do; null for this computer and Docker. */
  capabilities: CloudCapabilities.nullable(),
  /** Outbound network of a sandbox there; null where it isn't controlled. */
  network: SandboxNetworkMode.nullable(),
  /** An estimate of what an hour of work there costs, in US dollars; null when unknown. */
  hourlyUsd: z.number().nonnegative().nullable(),
});
export type HardenPlacement = z.infer<typeof HardenPlacement>;

/** `GET /api/harden/sandboxes/placements`: for a project, a provider and a role. */
export const HardenPlacementsQuery = z.object({
  projectId: Id,
  /** The session's provider: whether it can sign in where the sandbox runs. */
  provider: ProviderId.optional(),
  role: Role.default("agent"),
});
export type HardenPlacementsQuery = z.infer<typeof HardenPlacementsQuery>;
/** The query as a client sends it: the role may be left out. */
export type HardenPlacementsQueryInit = z.input<typeof HardenPlacementsQuery>;

/** Why the orchestrator's and the PMs' chats show "This computer", locked. */
export const HARDEN_PLACEMENT_LOCKED_REASON = "The orchestrator and PMs run on this computer";

/** What doesn't come along to a sandbox, under the picker's list. */
export const HARDEN_SANDBOX_PERSONAL_SETTINGS_NOTICE =
  "Your personal agent settings (user memory, skills, MCP servers, hooks) don't come along to a sandbox; the project's own do.";

/** Every place a new session of the project can run, and where it starts by default. */
export const HardenPlacements = z.object({
  /** Null for the orchestrator, which has no project and runs on this computer. */
  projectId: Id.nullable(),
  placements: z.array(HardenPlacement),
  /**
   * Where a new session starts unless the picker says otherwise: the project's backend when it
   * isn't this computer, else the Sandboxes page's default; this computer for a locked role.
   */
  defaultBackend: ProjectExecutionBackend,
  /** Why no other place can be chosen (the orchestrator and PMs); null for agent sessions. */
  locked: z.string().nullable(),
  /** The line under the list: what doesn't come along to a sandbox. */
  notice: z.string().min(1),
  /**
   * The project's default branch as GitHub reports it (C6): the picker warns before a sandbox
   * session starts when it isn't protected or signed commits are required. Null when it isn't
   * a GitHub project or wasn't read; absent from older servers.
   */
  protection: HardenRepoProtection.nullable().optional(),
});
export type HardenPlacements = z.infer<typeof HardenPlacements>;

/**
 * Where a session runs:
 * - `placed`: it runs there (a sandbox was made, or it runs on this computer);
 * - `pending`: its start hasn't made its sandbox yet, or it failed and the next message retries;
 * - `gone`: its sandbox was removed (an archived session).
 */
export const HardenSessionPlaceStatus = z.enum(["placed", "pending", "gone"]);
export type HardenSessionPlaceStatus = z.infer<typeof HardenSessionPlaceStatus>;

/** A session's place, as its header chip and its composer's picker show it. */
export const HardenSessionPlace = z.object({
  sessionId: Id,
  backend: ProjectExecutionBackend,
  label: z.string().min(1),
  where: HardenPlacementWhere,
  status: HardenSessionPlaceStatus,
  /** The provider's name for its sandbox (never a credential); null on this computer. */
  sandbox: z.string().nullable(),
  /** The cloud sandbox's state, when the provider reported it. */
  state: CloudSandboxState.nullable(),
  region: z.string().nullable(),
  /** Its size, e.g. "2 vCPU · 4 GB"; null on this computer or when unknown. */
  sizeLabel: z.string().nullable(),
  runStartedAt: Timestamp.nullable(),
  /** When the provider ends the current run; null without a cap or when it isn't running. */
  runExpiresAt: Timestamp.nullable(),
  /** What it cost so far, when the provider reports it or it can be estimated. */
  costUsd: z.number().nonnegative().nullable(),
  costSource: z.enum(["estimated", "reported"]).nullable(),
  /** The part of `costUsd` that is data transfer; absent when none or unknown. */
  transferUsd: z.number().nonnegative().optional(),
  /** The part of `costUsd` that is its kept disk's snapshot storage; absent when none. */
  storageUsd: z.number().nonnegative().optional(),
});
export type HardenSessionPlace = z.infer<typeof HardenSessionPlace>;

/**
 * `GET /api/harden/sandboxes/sessions/:id`: where the session runs, and the places its project's
 * next sessions can start (§8.2: choosing one sets where they start; this session stays).
 */
export const HardenSessionPlacement = z.object({
  place: HardenSessionPlace,
  /** The places for the project's next sessions, for the session's provider and role. */
  next: HardenPlacements,
  /** The Sandboxes page's default, which applies to a project on this computer. */
  pageDefault: ProjectExecutionBackend,
});
export type HardenSessionPlacement = z.infer<typeof HardenSessionPlacement>;

/**
 * `<home>/harden-session-placements.json`, written by the server only: the place each session
 * chose with the picker, so its start, a retried start and a restart keep it. A session not
 * listed follows its project's backend.
 */
export const HardenSessionPlacementsFile = z.object({
  version: z.literal(1),
  sessions: z.record(Id, ProjectExecutionBackend),
});
export type HardenSessionPlacementsFile = z.infer<typeof HardenSessionPlacementsFile>;
