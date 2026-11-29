import { z } from "zod";
import { Id, Timestamp } from "./common";
import { CloudNetworkPolicy, NO_NETWORK } from "./harden-sandboxes-network";

/**
 * Cloud sandboxes (CodeHarden, `docs/codeharden-cloud-sandboxes.md` §3): the provider-neutral
 * shapes of the backends the fork adds beside upstream's `local` and `docker`. Every cloud
 * backend runs the whole runner in a sandbox and is reached only through an exec link, as
 * Docker is (`docs/remote-runners.md` §5). The UI and orchestration read `CloudCapabilities`,
 * never a backend id.
 *
 * This module imports nothing of `execution.ts`: that file spreads `HARDEN_SANDBOX_BACKEND_IDS`
 * into upstream's enums and unions `HardenSandboxRef` into `SandboxRef`. The status, which
 * reuses upstream's codes, is in `harden-sandboxes-status.ts`.
 */

/**
 * The cloud backends the fork adds, spread into upstream's `ProjectExecutionBackend` and
 * `RunnerBackendId`:
 * - `fake-sandbox`: a scripted backend whose sandboxes are runners in the server's own process
 *   (development and tests); offered only when the server has the Fake provider on;
 * - `vercel-sandbox`: Vercel Sandbox (phase C7);
 * - `cloudflare-sandbox`: Cloudflare Containers (phase C11).
 * A backend is offered only when this server has a driver for it.
 */
export const HARDEN_SANDBOX_BACKEND_IDS = [
  "fake-sandbox",
  "vercel-sandbox",
  "cloudflare-sandbox",
] as const;

/** One of the fork's cloud backends. */
export const CloudBackendId = z.enum(HARDEN_SANDBOX_BACKEND_IDS);
export type CloudBackendId = z.infer<typeof CloudBackendId>;

/**
 * Whether a backend id (a project's, a runner record's) is one of the fork's cloud backends.
 * This asks which kind of backend it is, not which one: what a cloud backend can do is in its
 * `CloudCapabilities`.
 */
export function isCloudBackendId(backend: string): backend is CloudBackendId {
  return (HARDEN_SANDBOX_BACKEND_IDS as readonly string[]).includes(backend);
}

/** A size a backend offers for one sandbox. */
export const SandboxSize = z.object({
  /** The provider's id for it. */
  id: z.string().min(1),
  vcpus: z.number().positive(),
  memoryMb: z.int().positive(),
  /** How it is shown, e.g. "2 vCPU, 4 GB". */
  label: z.string().min(1),
});
export type SandboxSize = z.infer<typeof SandboxSize>;

/** When the provider reports a usage figure: while the sandbox runs, after a run, or never. */
export const CloudUsageTiming = z.enum(["live", "after-run", "none"]);
export type CloudUsageTiming = z.infer<typeof CloudUsageTiming>;

/** What a backend can do. The UI and orchestration branch on these, never on the backend id. */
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
  /** Copy a sandbox with its disk into a new one (a session fork). */
  fork: z.boolean(),
  /** Usage the provider reports per run, and when, for each figure. */
  usage: z.object({
    activeCpu: CloudUsageTiming,
    memory: CloudUsageTiming,
    network: CloudUsageTiming,
    cost: CloudUsageTiming,
  }),
  /** Output of a process in the sandbox can be read back (the runner's own log). */
  processLogs: z.boolean(),
  /** Public URLs for ports: how many, and whether the provider can require a token for them. */
  publicPorts: z.object({ max: z.int().nonnegative(), providerAuth: z.boolean() }),
  /** Outbound network control: none, a domain allow-list, or one that can change while running. */
  networkPolicy: z.enum(["none", "allow-list", "allow-list-live"]),
  /** API keys added to outbound requests by the provider's proxy, never entering the sandbox. */
  credentialInjection: z.boolean(),
  /** Where sandboxes can run. */
  regions: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })),
  /** The sizes a sandbox can have, smallest first. */
  sizes: z.array(SandboxSize).min(1),
  /** The sandboxes' CPU architecture (the runner bundle must match it). */
  arch: z.enum(["x64", "arm64"]),
});
export type CloudCapabilities = z.infer<typeof CloudCapabilities>;

/** Usage of one sandbox, as far as its provider reports it; each figure null when unknown. */
export const CloudUsage = z.object({
  /** CPU time spent working, in milliseconds. */
  activeCpuMs: z.int().nonnegative().nullable(),
  /** Time it ran, in milliseconds. */
  wallMs: z.int().nonnegative().nullable(),
  ingressBytes: z.int().nonnegative().nullable(),
  egressBytes: z.int().nonnegative().nullable(),
});
export type CloudUsage = z.infer<typeof CloudUsage>;

/** No usage reported (yet). */
export const NO_CLOUD_USAGE: CloudUsage = {
  activeCpuMs: null,
  wallMs: null,
  ingressBytes: null,
  egressBytes: null,
};

/**
 * A cloud sandbox's state: `creating`, `running`, `stopping`, `stopped` (its disk kept, as
 * `stopKeeps` says; a resume brings it back), `failed`, or `gone` (removed, or expired).
 */
export const CloudSandboxState = z.enum([
  "creating",
  "running",
  "stopping",
  "stopped",
  "failed",
  "gone",
]);
export type CloudSandboxState = z.infer<typeof CloudSandboxState>;

/** One cloud sandbox, as the Sandboxes page and the session header show it. */
export const CloudSandboxSummary = z.object({
  backend: CloudBackendId,
  /** The provider's handle on it; never a credential. */
  name: z.string().min(1),
  /** The runner record it serves (`runners.id`), and that record's session and project. */
  recordId: Id.nullable(),
  sessionId: Id.nullable(),
  projectId: Id.nullable(),
  state: CloudSandboxState,
  region: z.string().nullable(),
  vcpus: z.number().positive().nullable(),
  memoryMb: z.int().positive().nullable(),
  createdAt: Timestamp,
  /** When the current run started, and when the provider will stop it (`maxRunMs`). */
  runStartedAt: Timestamp.nullable(),
  runExpiresAt: Timestamp.nullable(),
  usage: CloudUsage,
  /** What it cost so far, in US dollars; null when it can't be told. */
  costUsd: z.number().nonnegative().nullable(),
  /** `reported` by the provider, or `estimated` by CodeHarden from the usage and a price table. */
  costSource: z.enum(["estimated", "reported"]),
  /** The CodeHarden version that made it. */
  version: z.string().nullable(),
  /**
   * The install label it carries (`codeharden.install`); null when it has none. The generic
   * layer keeps only sandboxes whose label is this install's id (`CloudExecutionBackend.listOwn`),
   * whatever a driver's `list` returns: an unlabelled one is never this install's.
   */
  installId: z.string().max(200).nullable().default(null),
});
export type CloudSandboxSummary = z.infer<typeof CloudSandboxSummary>;

/**
 * What to make a cloud sandbox for: one agent session's runner. The provider-neutral
 * counterpart of upstream's `SandboxSpec`, which `CloudExecutionBackend` maps to it.
 */
export const CloudSandboxSpec = z.object({
  /** The runner record the sandbox serves (`runners.id`). */
  recordId: Id,
  sessionId: Id,
  projectId: Id,
  /** The image or snapshot to start from (`CloudSandboxDriver.prepare`). */
  image: z.string().min(1),
  /** One of the backend's `CloudCapabilities.sizes`. */
  size: SandboxSize,
  /** One of the backend's regions; null for the provider's default. */
  region: z.string().nullable(),
  /**
   * Labels the provider keeps on the sandbox, so this install finds its sandboxes again
   * (`list`). Names and ids only, never a credential.
   */
  labels: z.record(z.string(), z.string()),
  /** Load the scripted Fake provider in the sandbox's runner (development and tests). */
  fake: z.boolean().default(false),
  /**
   * Its outbound network (§9.3), applied when it is made on a backend whose `networkPolicy`
   * isn't `none`. Left out, nothing is allowed: a sandbox is never opened by omission.
   */
  network: CloudNetworkPolicy.default(NO_NETWORK),
  /**
   * The person's git name and email on this computer (not secrets), which commits made in the
   * sandbox carry, as upstream gives Docker containers; left out, the image's own identity.
   */
  gitIdentity: z
    .object({
      name: z.string().max(200).nullable(),
      email: z.string().max(320).nullable(),
    })
    .optional(),
});
export type CloudSandboxSpec = z.infer<typeof CloudSandboxSpec>;
/** A spec as a caller gives it: `fake` and `network` may be left out (no network then). */
export type CloudSandboxSpecInit = z.input<typeof CloudSandboxSpec>;

/**
 * A cloud backend's handle on a sandbox, the fork's member of upstream's `SandboxRef` union.
 * It keeps upstream's field names, so code that reads a `SandboxRef` (its log lines and
 * messages) reads a cloud sandbox's the same way. Names only, never a credential; the runner
 * record keeps `container` (`RunnerRecord.sandboxRef`), from which `hardenSandboxRefFor` makes
 * the rest again after a server restart.
 */
export const HardenSandboxRef = z.object({
  backend: CloudBackendId,
  /** The provider's name for the sandbox (`CloudSandboxSummary.name`). */
  container: z.string().min(1),
  /** The sandbox's disk: a cloud sandbox's disk is its own, so it is named after it. */
  volume: z.string().min(1),
});
export type HardenSandboxRef = z.infer<typeof HardenSandboxRef>;

/** A cloud sandbox's reference from its backend and the name kept on its runner record. */
export function hardenSandboxRefFor(backend: CloudBackendId, name: string): HardenSandboxRef {
  return { backend, container: name, volume: `${name}-disk` };
}
