import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ProjectExecutionBackend } from "./execution";
import { CloudBackendId } from "./harden-sandboxes";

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
 * this computer. Each backend's phase adds its own (`harden.vercel.*` in C7).
 * - `harden.fake-sandbox.token`: the scripted backend's test credential (development and tests).
 */
export const HARDEN_SANDBOX_SECRET_KEYS = ["harden.fake-sandbox.token"] as const;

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
  /** Where to get it, shown under the field. */
  help: z.string().nullable(),
  /** The backend can't be used without it. */
  required: z.boolean(),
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

/** Labels of letters, digits and inner hyphens, at least two of them, 253 characters at most. */
const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Whether `host` is a plain hostname: no scheme, port, path, wildcard or IP address. */
export function isPlainHostname(host: string): boolean {
  if (!HOSTNAME.test(host)) return false;
  // An all-digit last label is an IPv4 address, not a name.
  return !/^\d+$/.test(host.slice(host.lastIndexOf(".") + 1));
}

/**
 * A host added to the restricted list: a plain hostname, matched exactly (no wildcards, which
 * would match more than they say). Spaces around it and capitals are taken off.
 */
export const SandboxHostname = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isPlainHostname, {
    error: (issue) =>
      `"${String(issue.input)}" isn't a plain hostname: give a name like registry.example.com, without a scheme, port, path or wildcard`,
  });
export type SandboxHostname = z.infer<typeof SandboxHostname>;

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

/**
 * One cloud backend's settings. Changes apply to sandboxes made after them. The lifecycle
 * figures (run cap, concurrency, idle stop) are stored and shown here; phase C4 enforces them.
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
  /** Stop a sandbox after this many minutes without a turn, a terminal or a viewer. */
  idleStopMinutes: z
    .int()
    .min(1)
    .max(24 * 60),
  /** Outbound network for its sandboxes; a project can override it. This computer only. */
  network: SandboxNetworkMode,
  /** Hosts added to the restricted list. This computer only. */
  extraHosts: SandboxExtraHosts,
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
    idleStopMinutes: 15,
    network: "restricted",
    extraHosts: [],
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
