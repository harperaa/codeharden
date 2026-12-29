import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ApprovalAction } from "./items";

/**
 * Process records (`docs/codeharden-verification-design.md` §3.3, "Process causes", phase 3b):
 * what wasted a run without failing a check, read by code from upstream's event log and the
 * Dashboard's refused merges. They never count towards first pass, failures by cause or fix
 * rounds; the Verification page lists them under their own heading.
 */

/** Longest stop reason a process record keeps (a factory stop's reason only). */
export const VERIFICATION_PROCESS_REASON_MAX = 200;

/**
 * What wasted a run: an approval an agent waited on, a session stopped and resumed, a push after
 * the pull request was ready, a merge conflict, a builder cut off by a runner restart.
 */
export const VerificationProcessCause = z.enum([
  "approval_wait",
  "stopped_resumed",
  "push_after_ready",
  "merge_conflict",
  "builder_restarted",
]);
export type VerificationProcessCause = z.infer<typeof VerificationProcessCause>;

/**
 * An approval's command, by its form (`commandClass`): `compound` (`&&`, `||`, `;`, a pipe,
 * `$(…)`, a backtick or a heredoc), `network`, `git`, `package_manager`, `other`. Read from the
 * command text only; the approval classifier is never called or changed.
 */
export const VerificationCommandClass = z.enum([
  "compound",
  "network",
  "git",
  "package_manager",
  "other",
]);
export type VerificationCommandClass = z.infer<typeof VerificationCommandClass>;

/** `process.recorded`: one occurrence of a process cause, with the time it cost. */
export const VerificationProcessEvent = z.object({
  id: Id,
  projectId: Id,
  cause: VerificationProcessCause,
  sessionId: Id.nullable(),
  prNumber: z.int().positive().nullable(),
  factoryItemId: Id.nullable(),
  /** `approval_wait` only: the command's form; null without a command. */
  commandClass: VerificationCommandClass.nullable(),
  /** `approval_wait` only: what the agent asked to do. */
  action: ApprovalAction.nullable(),
  /** A factory stop's reason only (`stopped_resumed` of a factory builder or reviewer). */
  reason: z.string().max(VERIFICATION_PROCESS_REASON_MAX).nullable(),
  waitedMs: z.int().nonnegative(),
  startedAt: Timestamp,
  endedAt: Timestamp,
  /** The upstream event log's `seq` it was read from; null for a Dashboard refusal. */
  sourceSeq: z.int().positive().nullable(),
});
export type VerificationProcessEvent = z.infer<typeof VerificationProcessEvent>;
