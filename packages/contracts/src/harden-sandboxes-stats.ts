import { z } from "zod";
import { Id, Timestamp } from "./common";
import { HardenHandoffRunnerCommandResults, HardenHandoffRunnerCommands } from "./harden-handoff";
import { HardenPreviewRunnerCommandResults, HardenPreviewRunnerCommands } from "./harden-preview";
import { HardenGateRunnerCommandResults, HardenGateRunnerCommands } from "./harden-public-link";
import {
  HardenSandboxRunnerCommandResults,
  HardenSandboxRunnerCommands,
} from "./harden-sandboxes-sign-in";
import {
  HardenVerificationRunnerCommandResults,
  HardenVerificationRunnerCommands,
} from "./harden-verification-fetch";
import {
  HardenVerifyRunnerCommandResults,
  HardenVerifyRunnerCommands,
} from "./harden-verification-local";

/**
 * Live CPU, memory and disk of a sandbox's runner (`docs/codeharden-cloud-sandboxes.md` §10.2):
 * the runner reads its own cgroup and `/proc` when asked (`harden.stats`), the same on Docker
 * and every cloud backend. The server asks only while someone looks at that session or the
 * Sandboxes page. Off Linux, or where a figure can't be read, it is null and `available` says
 * why: nothing is guessed.
 */
export const RunnerStats = z.object({
  /** False when none of the figures could be read (not Linux, no cgroup or `/proc`). */
  available: z.boolean(),
  /** Why figures are missing; null when every one was read. The runner's words: bounded. */
  reason: z.string().max(2000).nullable(),
  /** CPU time the runner's cgroup used since it started, in microseconds. */
  cpuUsageUsec: z.int().nonnegative().nullable(),
  /** The cgroup's CPU limit in CPUs (`cpu.max`); null when unlimited or unknown. */
  cpuLimit: z.number().positive().nullable(),
  memoryBytes: z.int().nonnegative().nullable(),
  /** The cgroup's memory limit (`memory.max`), else the machine's memory. */
  memoryLimitBytes: z.int().positive().nullable(),
  /** The runner home's file system: used and total bytes. */
  diskUsedBytes: z.int().nonnegative().nullable(),
  diskTotalBytes: z.int().positive().nullable(),
  /** The load average over one minute, from `/proc/loadavg`. */
  load1: z.number().nonnegative().nullable(),
  at: Timestamp,
});
export type RunnerStats = z.infer<typeof RunnerStats>;

/**
 * The fork's runner commands, spread into upstream's `RunnerCommand` union (one line in
 * `runner/commands.ts`): `harden.stats` reads the runner's own figures and nothing else, and
 * `harden.preview.*` runs a session's dev preview in its sandbox (`harden-preview.ts`), and
 * `harden.gate.*` puts the token gate of a public link in front of it (`harden-public-link.ts`),
 * and `harden.git.changes`/`harden.git.wip` list and commit a handoff's work (`harden-handoff.ts`),
 * and `harden.git.fetchPr` puts a fork's pull request head under an outside reviewer
 * (`harden-verification-fetch.ts`), and `harden.verify.*` runs verification's local test job in
 * the review session's sandbox (`harden-verification-local.ts`).
 */
export const HardenRunnerCommands = [
  z.object({ name: z.literal("harden.stats") }),
  ...HardenPreviewRunnerCommands,
  ...HardenGateRunnerCommands,
  ...HardenSandboxRunnerCommands,
  ...HardenHandoffRunnerCommands,
  ...HardenVerificationRunnerCommands,
  ...HardenVerifyRunnerCommands,
] as const;

/** Their results, spread into upstream's `RunnerCommandResults`. */
export const HardenRunnerCommandResults = {
  "harden.stats": RunnerStats,
  ...HardenPreviewRunnerCommandResults,
  ...HardenGateRunnerCommandResults,
  ...HardenSandboxRunnerCommandResults,
  ...HardenHandoffRunnerCommandResults,
  ...HardenVerificationRunnerCommandResults,
  ...HardenVerifyRunnerCommandResults,
} as const;

/**
 * `GET /api/harden/sandboxes/sessions/:id/stats`: the session's sandbox's live figures, or why
 * there are none (not in a sandbox, stopped, or a runner that can't say).
 */
export const HardenSandboxStats = z.object({
  sessionId: Id,
  stats: RunnerStats.nullable(),
  reason: z.string().max(4000).nullable(),
});
export type HardenSandboxStats = z.infer<typeof HardenSandboxStats>;
