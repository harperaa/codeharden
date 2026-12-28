import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * Audit reuse (phase 4b, `docs/codeharden-verification-design.md` §3.2, the reuse table's
 * `security` audit row). Each audit verification runs on a head is stored as an `audit.recorded`
 * row with its input key: the blob ids of the head's dependency files (the `dependencies` clash
 * group: lockfiles, manifests and install settings) and the audit command. A later run whose head
 * has the same key may take a stored **failure** under 24 hours old as its first result, so it
 * turns red sooner; the audit still runs on its own head, and only that result can pass `security`.
 * A stored pass is never reused.
 */

/** How long a stored audit result may be reused: advisories change. */
export const VERIFICATION_AUDIT_REUSE_MS = 24 * 60 * 60 * 1000;

/** Longest stored audit detail. */
export const VERIFICATION_AUDIT_DETAIL_MAX = 500;

/** `audit.recorded`: the result of the audit command run on one head, with its input key. */
export const VerificationAudit = z.object({
  id: Id,
  projectId: Id,
  runId: Id,
  prNumber: z.int().positive(),
  headSha: z.string().min(1),
  /** sha256 over the check, its version, the command and the dependency files' paths and blobs. */
  inputKey: z.string().min(1),
  ok: z.boolean(),
  detail: z.string().max(VERIFICATION_AUDIT_DETAIL_MAX),
  at: Timestamp,
});
export type VerificationAudit = z.infer<typeof VerificationAudit>;
