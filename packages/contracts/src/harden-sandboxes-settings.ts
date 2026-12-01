import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ProjectExecutionBackend } from "./execution";
import { CloudBackendId } from "./harden-sandboxes";
import { SandboxHostname } from "./harden-sandboxes-network";
import { HARDEN_PROVIDER_SECRET_KEYS } from "./harden-sandboxes-sign-in";
import { CloudPlanId } from "./harden-sandboxes-status";
import { HARDEN_VERCEL_SECRET_KEYS } from "./harden-sandboxes-vercel";

/**
 * Settings › Sandboxes (`docs/codeharden-cloud-sandboxes.md` §7): what a person sets for the
 * cloud backends. Everything here lives in `<home>/harden-sandboxes.json`, which only the
 * server reads and writes; the backends' credentials live only in the OS keychain, under the
 * keys below, and are never returned, logged or stored anywhere else.
 */

/**
 * The keychain entries the cloud backends' credentials use, spread into upstream's `SecretKey`
 * so the server's `SecretStore` keeps them. Upstream's own `/api/secrets` routes refuse these
 * keys: they are set and removed only through `/api/harden/sandboxes/settings/credentials`, on
 * this computer. Each backend's phase adds its own.
 * - `harden.fake-sandbox.token`: the scripted backend's test credential (development and tests).
 * - `harden.vercel.*`: Vercel Sandbox's access token, team id and project id (C7).
 * - the provider credentials for sandboxes (`HARDEN_PROVIDER_SECRET_KEYS`, C6), set and removed
 *   only through `/api/harden/sandboxes/sign-in`, on this computer.
 */
export const HARDEN_SANDBOX_SECRET_KEYS = [
  "harden.fake-sandbox.token",
  ...HARDEN_VERCEL_SECRET_KEYS,
  ...HARDEN_PROVIDER_SECRET_KEYS,
] as const;

/** A keychain entry of a cloud backend's credential. */
export const HardenSandboxSecretKey = z.enum(HARDEN_SANDBOX_SECRET_KEYS);
export type HardenSandboxSecretKey = z.infer<typeof HardenSandboxSecretKey>;

/** Whether a keychain key is one of the cloud backends' (which upstream's routes refuse). */
export function isHardenSandboxSecretKey(key: string): key is HardenSandboxSecretKey {
  return (HARDEN_SANDBOX_SECRET_KEYS as readonly string[]).includes(key);
}

/** One credential a backend asks for. Its value is never shown back: only whether it is set. */
export const CloudCredentialField = z.object({
  key: HardenSandboxSecretKey,
  /** How it is labelled on the page, e.g. "Access token". */
  label: z.string().min(1),
  /** What it is for and where to get it, shown under the field. */
  help: z.string().nullable(),
  /** The backend can't be used without it. */
  required: z.boolean(),
  /**
   * It says where the backend's sandboxes and runner images are made (a team, a project): what
   * was made under one value stays there when it changes. The server refuses to change or remove
   * it while this install has sandboxes there, and forgets the runner images it prepared there
   * once it changes; the page warns before. Absent: false.
   */
  scope: z.boolean().optional(),
});
export type CloudCredentialField = z.infer<typeof CloudCredentialField>;

/**
 * Outbound network in a sandbox (§9.3): `restricted` to GitHub, the package registries, the
 * enabled providers' API hosts and the hosts the person adds; `open` to the whole internet.
 */
export const SandboxNetworkMode = z.enum(["restricted", "open"]);
export type SandboxNetworkMode = z.infer<typeof SandboxNetworkMode>;

/** At most this many hosts a person adds to a backend's restricted list. */
export const HARDEN_SANDBOX_EXTRA_HOSTS_MAX = 64;

/** The hosts added to a backend's restricted list: plain hostnames, each once, at most 64. */
export const SandboxExtraHosts = z
  .array(SandboxHostname)
  .max(HARDEN_SANDBOX_EXTRA_HOSTS_MAX, {
    error: `At most ${HARDEN_SANDBOX_EXTRA_HOSTS_MAX} extra hosts`,
  })
  .superRefine((hosts, ctx) => {
    const seen = new Set<string>();
    for (const host of hosts) {
      if (seen.has(host)) ctx.addIssue({ code: "custom", message: `"${host}" is listed twice` });
      seen.add(host);
    }
  });

/** The monthly spending cap a backend starts with, in US dollars (design §14, question 3). */
export const HARDEN_DEFAULT_MONTHLY_CAP_USD = 20;

/** The per-session hourly cost a backend warns at before anyone set one, in US dollars. */
export const HARDEN_DEFAULT_HOURLY_WARN_USD = 0.5;

/**
 * How long a sandbox with nothing going on keeps running before anyone set it. The owner's rule
 * (2026-11-28): a sandbox waiting for anything more than a few minutes stops to save cost and
 * resumes when needed.
 */
export const HARDEN_DEFAULT_IDLE_STOP_MINUTES = 5;

/** How long a sandbox that only waits on a person keeps running before anyone set it. */
export const HARDEN_DEFAULT_WAITING_STOP_MINUTES = 5;

/** How long a public preview link lives before anyone set it (C9, the final review's I-D). */
export const HARDEN_DEFAULT_PUBLIC_LINK_MINUTES = 60;

/**
 * One cloud backend's settings. Region and size apply to sandboxes made after a change; the
 * lifecycle (run cap, concurrency, idle and waiting stops) and the spending cap apply at once.
 * Raising the run cap, concurrency, the idle or waiting stop, the spending cap or the warning
 * (or clearing one) is this computer only; lowering is open to any signed-in device.
 */
export const CloudBackendSettings = z.object({
  /** Offered for new sessions. Turning a backend on is this computer only. */
  enabled: z.boolean(),
  /** One of the backend's regions; null for the provider's default. */
  region: z.string().min(1).max(64).nullable(),
  /** One of the backend's sizes (`SandboxSize.id`); null for the smallest that fits. */
  sizeId: z.string().min(1).max(64).nullable(),
  /** How long one run may last before it is rolled over; null for the backend's own cap. */
  runCapMinutes: z
    .int()
    .min(5)
    .max(7 * 24 * 60)
    .nullable(),
  /** How many of its sandboxes may run at once; a start past it waits for one to stop. */
  concurrency: z.int().min(1).max(100),
  /**
   * Stop a sandbox after this many minutes without a turn, a terminal or a viewer (default 5).
   * A turn that is running is never stopped for it.
   */
  idleStopMinutes: z
    .int()
    .min(1)
    .max(24 * 60),
  /**
   * The most a sandbox keeps running while it only waits on a person: a question or approval
   * left unanswered, or an open terminal nobody types in. Counted from the last turn, message,
   * keystroke or viewer; never less than `idleStopMinutes` (default 5). Stopping keeps the disk,
   * and answering, a message or a new terminal wakes it: an answer to a question goes to the agent
   * with the resume, an approval is asked again. Raising it is this computer only.
   */
  waitingStopMinutes: z
    .int()
    .min(5)
    .max(24 * 60)
    .default(HARDEN_DEFAULT_WAITING_STOP_MINUTES),
  /** Outbound network for its sandboxes; a project can override it. This computer only. */
  network: SandboxNetworkMode,
  /** Hosts added to the restricted list. This computer only. */
  extraHosts: SandboxExtraHosts,
  /**
   * The most its sandboxes may cost in a calendar month (the usage settings' timezone), in US
   * dollars; null for no cap. At the cap no new sandbox starts and idle ones stop; a running
   * turn finishes. Raising it or turning it off is this computer only.
   */
  monthlyCapUsd: z
    .number()
    .positive()
    .max(100_000)
    .nullable()
    .default(HARDEN_DEFAULT_MONTHLY_CAP_USD),
  /**
   * A session's timeline is warned once a run costs this much an hour or more; null for no
   * warning. Raising it or turning it off is this computer only.
   */
  hourlyWarnUsd: z
    .number()
    .positive()
    .max(10_000)
    .nullable()
    .default(HARDEN_DEFAULT_HOURLY_WARN_USD),
  /**
   * The provider account's plan as a person stated it, for a backend whose plan changes what is
   * counted or allowed (`CloudAccountPlan`): used while the plan can't be read, exactly as a read
   * one; a plan read from the provider always wins. Null or absent: not stated (cautious).
   * Stating one is this computer only; clearing it is allowed from any device.
   */
  statedPlan: CloudPlanId.nullable().optional(),
  /**
   * "Allow public preview links" (phase C9, `harden-public-link.ts`): a person may give a
   * session's running dev preview a public link behind the runner's token gate. Off by default;
   * turning it on is this computer only, off from any device. A backend that can't open a public
   * port shows "Not available" and never makes one, whatever this says.
   */
  publicLinks: z.boolean().default(false),
  /**
   * The longest a public preview link lives, in minutes (default 60, the final review's I-D): a
   * link older than this is revoked, its gate and port closed, whatever else happens. Lowering it
   * is open to any device and applies to open links at once; raising it is this computer only.
   */
  publicLinkMinutes: z
    .int()
    .min(5)
    .max(24 * 60)
    .default(HARDEN_DEFAULT_PUBLIC_LINK_MINUTES),
});
export type CloudBackendSettings = z.infer<typeof CloudBackendSettings>;

/** A backend's settings before anyone changed them: off unless `enabled` says otherwise. */
export function defaultCloudBackendSettings(enabled = false): CloudBackendSettings {
  return {
    enabled,
    region: null,
    sizeId: null,
    runCapMinutes: null,
    concurrency: 4,
    idleStopMinutes: HARDEN_DEFAULT_IDLE_STOP_MINUTES,
    waitingStopMinutes: HARDEN_DEFAULT_WAITING_STOP_MINUTES,
    network: "restricted",
    extraHosts: [],
    monthlyCapUsd: HARDEN_DEFAULT_MONTHLY_CAP_USD,
    hourlyWarnUsd: HARDEN_DEFAULT_HOURLY_WARN_USD,
    publicLinks: false,
    publicLinkMinutes: HARDEN_DEFAULT_PUBLIC_LINK_MINUTES,
  };
}

/**
 * A runner image or snapshot a backend prepared (§5.4), written by the server when it prepares
 * one, never by a request: the provider's id for it, where and for which build.
 */
export const CloudRunnerSnapshot = z.object({
  /** The provider's id of the snapshot or image. */
  image: z.string().min(1),
  region: z.string().nullable(),
  /** The CodeHarden version it was made for. */
  version: z.string().min(1),
  /** A digest of everything that went into it, so a changed recipe prepares again. */
  digest: z.string().min(1),
  createdAt: Timestamp,
  sizeBytes: z.int().nonnegative().nullable(),
});
export type CloudRunnerSnapshot = z.infer<typeof CloudRunnerSnapshot>;

/**
 * Package install scripts in a project's sandboxes (§9.6): `on`, `off`, or null for the default
 * (off for factory and automation sessions, on for sessions a person starts).
 */
export const SandboxInstallScripts = z.enum(["on", "off"]);
export type SandboxInstallScripts = z.infer<typeof SandboxInstallScripts>;

/** One project's overrides for its sandboxes; null fields follow the backend or the default. */
export const HardenSandboxProjectSettings = z.object({
  /** Outbound network for this project's sandboxes. This computer only. */
  network: SandboxNetworkMode.nullable(),
  /** Package install scripts in this project's sandboxes. This computer only. */
  installScripts: SandboxInstallScripts.nullable(),
});
export type HardenSandboxProjectSettings = z.infer<typeof HardenSandboxProjectSettings>;

/** What a project has before anyone set an override. */
export const NO_SANDBOX_PROJECT_SETTINGS: HardenSandboxProjectSettings = {
  network: null,
  installScripts: null,
};

/** What a person sets on the Sandboxes page (`PUT /api/harden/sandboxes/settings`). */
export const SetHardenSandboxesSettings = z.object({
  /** Where new sessions run unless a project or the picker says otherwise. */
  defaultBackend: ProjectExecutionBackend,
  /** Each backend this server can drive; one left out keeps what it has. */
  backends: z.partialRecord(CloudBackendId, CloudBackendSettings),
  /** Projects with overrides; a project left out has none. */
  projects: z.record(Id, HardenSandboxProjectSettings),
});
export type SetHardenSandboxesSettings = z.infer<typeof SetHardenSandboxesSettings>;

/** `<home>/harden-sandboxes.json`: what the page sets, and the snapshots the server prepared. */
export const HardenSandboxesSettings = SetHardenSandboxesSettings.extend({
  snapshots: z.partialRecord(CloudBackendId, z.array(CloudRunnerSnapshot)),
});
export type HardenSandboxesSettings = z.infer<typeof HardenSandboxesSettings>;

/** The settings before anyone changed them: sessions run on this computer. */
export function defaultHardenSandboxesSettings(): HardenSandboxesSettings {
  return { defaultBackend: "local", backends: {}, projects: {}, snapshots: {} };
}
