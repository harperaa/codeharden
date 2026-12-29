import { z } from "zod";
import { Id } from "./common";
import { DEV_PREVIEW_MAX_PORTS, DevPreviewSettings } from "./dev-preview";

/**
 * A session's dev preview in its sandbox (CodeHarden, `docs/dev-preview.md` "In a sandbox",
 * `docs/codeharden-cloud-sandboxes.md` §10.4): the server sends the project's confirmed commands
 * to that session's own runner, which runs them in the session's clone with the same engine and
 * process-family rule as a preview on this computer.
 *
 * Only the server starts one, and only from `<home>/dev-preview.json` through its starter: no
 * runner, agent, tool or repository file names a command. The runner is untrusted: the server
 * acts only on answers about a run it started itself (`run`, a random id), from the runner the
 * session is routed to, and builds the link from a loopback port alone.
 */

/** The server's id for one start of a preview; the runner echoes it and knows no other. */
export const HardenPreviewRunId = z.string().regex(/^[a-z0-9]{16,64}$/);
export type HardenPreviewRunId = z.infer<typeof HardenPreviewRunId>;

const PreviewPort = z.int().min(1024).max(65535);

/** What a preview in a sandbox shows while it is asked for. `off` never comes from a runner. */
export const HardenPreviewRunStatus = z.enum([
  "preparing",
  "starting",
  "running",
  "stopped",
  "failed",
]);
export type HardenPreviewRunStatus = z.infer<typeof HardenPreviewRunStatus>;

/**
 * `harden.preview.start`: run the confirmed commands in the session's clone (`cwd`, inside the
 * runner's own workspace), on `portCount` free ports of `portRange`, none of them in `avoid`.
 * A start for a session whose preview runs replaces it.
 */
export const HardenPreviewStartCommand = z.object({
  name: z.literal("harden.preview.start"),
  sessionId: Id,
  run: HardenPreviewRunId,
  /** The session's workspace in the sandbox, as its runner reported it when it was made. */
  cwd: z.string().min(1).max(4096),
  command: DevPreviewSettings.shape.command,
  prepareCommand: DevPreviewSettings.shape.prepareCommand,
  portVars: DevPreviewSettings.shape.portVars,
  portCount: z.int().min(1).max(DEV_PREVIEW_MAX_PORTS),
  portRange: z.object({ from: PreviewPort, to: PreviewPort }),
  avoid: z.array(PreviewPort).max(64).default([]),
  urlFrom: DevPreviewSettings.shape.urlFrom,
  urlPattern: DevPreviewSettings.shape.urlPattern,
});
export type HardenPreviewStartCommand = z.infer<typeof HardenPreviewStartCommand>;

/** The ports the runner gave the preview, in the order of the port variables. */
export const HardenPreviewStarted = z.object({
  run: HardenPreviewRunId,
  ports: z.array(PreviewPort).min(1).max(DEV_PREVIEW_MAX_PORTS),
});
export type HardenPreviewStarted = z.infer<typeof HardenPreviewStarted>;

/** `harden.preview.status`: the run's state, and its log lines from `since` on. */
export const HardenPreviewStatusCommand = z.object({
  name: z.literal("harden.preview.status"),
  sessionId: Id,
  run: HardenPreviewRunId,
  /** How many log lines the server already has of this run. */
  since: z.int().nonnegative(),
});
export type HardenPreviewStatusCommand = z.infer<typeof HardenPreviewStatusCommand>;

/** Most log lines one status answer carries; the next asks from where it ended. */
export const HARDEN_PREVIEW_LINES_PER_STATUS = 500;

export const HardenPreviewRunState = z.object({
  run: HardenPreviewRunId,
  /** False when the runner has no such run (it restarted, or the sandbox was stopped). */
  known: z.boolean(),
  status: HardenPreviewRunStatus.nullable(),
  /** The address the runner found answering, in the sandbox; the server checks it is loopback. */
  url: z.string().max(2000).nullable(),
  /** Why it is stopped or failed, or a notice; the runner's own words, shown as plain text. */
  message: z.string().max(2000).nullable(),
  /** Log lines from `since` on; may hold what the project prints. */
  lines: z.array(z.string().max(4000)).max(HARDEN_PREVIEW_LINES_PER_STATUS),
  /** How many lines the run has logged so far: the next `since`. */
  next: z.int().nonnegative(),
  /** The line still being written (no line end yet), if any. */
  partial: z.string().max(4000).nullable(),
  /**
   * How long ago the run's public-link gate last passed a request on (the final review's I-D),
   * in milliseconds; null when it has no gate or the gate passed nothing yet. The runner's claim:
   * the server counts it as use only while it has a link open for the session itself, and never
   * at the spending cap.
   */
  gateIdleMs: z.int().nonnegative().nullable().default(null),
});
export type HardenPreviewRunState = z.infer<typeof HardenPreviewRunState>;

/** `harden.preview.stop`: end the run's processes (the process-family rule), and forget it. */
export const HardenPreviewStopCommand = z.object({
  name: z.literal("harden.preview.stop"),
  sessionId: Id,
  run: HardenPreviewRunId,
});
export type HardenPreviewStopCommand = z.infer<typeof HardenPreviewStopCommand>;

export const HardenPreviewStopped = z.object({
  /** False when the runner had no such run: nothing of it was left to end. */
  stopped: z.boolean(),
});
export type HardenPreviewStopped = z.infer<typeof HardenPreviewStopped>;

/** The preview's commands, spread into upstream's `RunnerCommand` union (`runner/commands.ts`). */
export const HardenPreviewRunnerCommands = [
  HardenPreviewStartCommand,
  HardenPreviewStatusCommand,
  HardenPreviewStopCommand,
] as const;

/** Their results, spread into upstream's `RunnerCommandResults`. */
export const HardenPreviewRunnerCommandResults = {
  "harden.preview.start": HardenPreviewStarted,
  "harden.preview.status": HardenPreviewRunState,
  "harden.preview.stop": HardenPreviewStopped,
} as const;
