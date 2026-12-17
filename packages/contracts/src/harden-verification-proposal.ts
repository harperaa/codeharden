import { z } from "zod";
import { Id, Timestamp } from "./common";
import { VerificationCause } from "./harden-verification-cause";
import { VerificationProcessCause } from "./harden-verification-process";

/**
 * Proposals of the learning loop (`docs/codeharden-verification-design.md` §3.4, steps 5 to 7):
 * a code check for a cause that keeps coming back, a process fix for a process cause that keeps
 * wasting runs, and a line for the repository's `AGENTS.md` for a lesson that has worked for 60
 * days. Their text is written by code from the record's facts only: never a reviewer's, a
 * comment's or an outside tool's words, and never a command to allow. Nothing is filed without a
 * person's click. Recorded as `proposal.recorded`, then `proposal.changed` carrying it whole.
 */

/** Longest proposal text (the issue body code writes). */
export const VERIFICATION_PROPOSAL_TEXT_MAX = 5_000;

/** What a proposal asks for. `global_lesson` and `shared_check` are phase 6's. */
export const VerificationProposalKind = z.enum([
  "code_check",
  "process_fix",
  "agents_md_line",
  "global_lesson",
  "shared_check",
]);
export type VerificationProposalKind = z.infer<typeof VerificationProposalKind>;

/** Where a proposal stands: open on the page, filed as an issue, merged, or dismissed by a person. */
export const VerificationProposalState = z.enum(["open", "filed", "merged", "dismissed"]);
export type VerificationProposalState = z.infer<typeof VerificationProposalState>;

/**
 * The kind of fix a process proposal suggests, chosen by code from its cause (§3.4, step 6):
 * a guidance line for `AGENTS.md`, an allowed command a person adds (the text never names one),
 * a setting, a look at the runner, or the merge order.
 */
export const VerificationProcessFixKind = z.enum([
  "guidance_line",
  "allowed_command",
  "setting",
  "runner_look",
  "merge_order",
]);
export type VerificationProcessFixKind = z.infer<typeof VerificationProcessFixKind>;

/** A lesson's failure rate before and after it entered briefs, per 10 runs; null: no runs. */
export const VerificationProposalFigures = z.object({
  before: z.number().nonnegative().nullable(),
  after: z.number().nonnegative().nullable(),
});
export type VerificationProposalFigures = z.infer<typeof VerificationProposalFigures>;

/**
 * A shared check's decision in another project (phase 6). The PM gets no tool for it: an adoption
 * is read from an issue by a trusted author carrying the adopt line (`by: issue_line`), or a person
 * records adopt or decline on the page (`by: person`). `pr` and `mergedAt`: the merged pull request
 * that resolved the adopting issue, from when the check is measured in that project.
 */
export const VerificationProposalDecision = z.object({
  projectId: Id,
  decision: z.enum(["adopt", "decline"]),
  reason: z.string().max(500),
  issue: z.int().positive().optional(),
  changes: z.string().max(500).optional(),
  by: z.enum(["person", "issue_line"]).optional(),
  pr: z.int().positive().optional(),
  mergedAt: Timestamp.optional(),
  at: Timestamp,
});
export type VerificationProposalDecision = z.infer<typeof VerificationProposalDecision>;

const proposalFields = z.object({
  id: Id,
  projectId: Id,
  kind: VerificationProposalKind,
  cause: z.union([VerificationCause, VerificationProcessCause]),
  /** The folder it concerns (at most three levels); null: the whole repository. */
  area: z.string().min(1).max(300).nullable(),
  /**
   * What makes two proposals the same (kind, cause, area, and a process proposal's command class
   * or a lesson's id): one is open or filed at a time, and a new one counts only what came after.
   */
  key: z.string().min(1).max(500),
  /** The issue's title, written by code. */
  title: z.string().min(1).max(200),
  /** The issue's body, written by code from facts only. */
  text: z.string().min(1).max(VERIFICATION_PROPOSAL_TEXT_MAX),
  /** How many occurrences it was proposed on (failures, or process records). */
  count: z.int().nonnegative(),
  /** A process proposal's time lost over those occurrences; null otherwise. */
  lostMs: z.int().nonnegative().nullable(),
  /** A process proposal's kind of fix; null otherwise. */
  fixKind: VerificationProcessFixKind.nullable(),
  /** The lesson it came from (a retired lesson's check, an `AGENTS.md` line); null otherwise. */
  lessonId: Id.nullable(),
  figures: VerificationProposalFigures.nullable(),
  /** A shared check's example (phase 6); null otherwise. */
  example: z
    .object({
      projectId: Id,
      prNumber: z.int().positive(),
      url: z.string().min(1).max(2000),
      paths: z.array(z.string().min(1).max(1000)).max(50),
    })
    .nullable(),
  state: VerificationProposalState,
  /** The issue a person filed it as. */
  issue: z.int().positive().nullable(),
  /** The merged pull request that closed that issue. */
  pr: z.int().positive().nullable(),
  decisions: z.array(VerificationProposalDecision).default([]),
  /** Why a person dismissed it; null otherwise. */
  dismissedReason: z.string().max(500).nullable(),
  /** The set-aside record file a **Start a new record** imported it from; null otherwise. */
  importedFrom: z.string().min(1).max(300).nullable().default(null),
  createdAt: Timestamp,
  changedAt: Timestamp,
});

/** A filed or merged proposal names its issue; only a merged one names the pull request. */
export const VerificationProposal = proposalFields.superRefine((p, ctx) => {
  if ((p.state === "filed" || p.state === "merged") && p.issue === null) {
    ctx.addIssue({ code: "custom", path: ["issue"], message: "A filed proposal names its issue" });
  }
  if ((p.state === "merged") !== (p.pr !== null)) {
    ctx.addIssue({
      code: "custom",
      path: ["pr"],
      message: "A merged proposal, and only one, names its pull request",
    });
  }
  if ((p.state === "dismissed") !== (p.dismissedReason !== null)) {
    ctx.addIssue({
      code: "custom",
      path: ["dismissedReason"],
      message: "A dismissed proposal, and only one, has a reason",
    });
  }
});
export type VerificationProposal = z.infer<typeof VerificationProposal>;
