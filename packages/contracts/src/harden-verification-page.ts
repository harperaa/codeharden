import { z } from "zod";
import { Id } from "./common";
import {
  VERIFICATION_TEXT_MAX,
  VerificationChangeClass,
  VerificationCheckName,
  VerificationOrigin,
} from "./harden-verification";
import { VerificationCommandClass, VerificationProcessCause } from "./harden-verification-process";

/**
 * The Verification page's phase 3b parts (`docs/codeharden-verification-design.md` §3.3
 * "Measures", §3.5): the waiting measures, process records, caught before the pull request, CI on
 * docs-only pushes, the per-class and per-origin splits, the outside review tools, and the
 * factory intake's state. Every figure whose denominator is 0 is null, never 0.
 */

const Rate = z.number().min(0).max(1).nullable();
const Ms = z.number().nonnegative().nullable();
const Count = z.int().nonnegative();

/** A median and p90 over some waits, and how many there were. */
export const VerificationWaitFigure = z.object({ count: Count, medianMs: Ms, p90Ms: Ms });
export type VerificationWaitFigure = z.infer<typeof VerificationWaitFigure>;

const noWait = (): VerificationWaitFigure => ({ count: 0, medianMs: null, p90Ms: null });

/**
 * Time waiting (§3.3, "Time waiting on a person", "Time waiting on approvals"), over pull requests
 * finished in the window: runs needing a person until something moved them on, a pass until its
 * merge, and the approvals agents waited on, by the command's form.
 */
export const VerificationWaiting = z.object({
  needsPerson: VerificationWaitFigure,
  verifiedToMerge: VerificationWaitFigure,
  approvals: z.object({
    count: Count,
    totalMs: z.number().nonnegative(),
    medianMs: Ms,
    byClass: z.partialRecord(
      VerificationCommandClass,
      z.object({ count: Count, totalMs: z.number().nonnegative() }),
    ),
  }),
});
export type VerificationWaiting = z.infer<typeof VerificationWaiting>;

export const emptyVerificationWaiting = (): VerificationWaiting => ({
  needsPerson: noWait(),
  verifiedToMerge: noWait(),
  approvals: { count: 0, totalMs: 0, medianMs: null, byClass: {} },
});

/** One process cause's occurrences in the window and the time they cost. */
export const VerificationProcessRow = z.object({
  cause: VerificationProcessCause,
  count: z.int().positive(),
  waitedMs: z.number().nonnegative(),
});
export type VerificationProcessRow = z.infer<typeof VerificationProcessRow>;

/**
 * Preflight runs with a failure whose pull request opened with that failure gone (`caught`), out
 * of the preflight runs with a failure in the window (`failed`).
 */
export const VerificationCaughtBefore = z.object({ failed: Count, caught: Count, rate: Rate });
export type VerificationCaughtBefore = z.infer<typeof VerificationCaughtBefore>;

/**
 * Heads whose push changed documentation only on which the listed CI checks ran
 * (`docsOnlyWithCi`), out of the heads with CI in the window, and the time CI took on them
 * (from each run's start to CI's result, so approximate).
 */
export const VerificationCiDocsOnly = z.object({
  headsWithCi: Count,
  docsOnlyWithCi: Count,
  rate: Rate,
  ciMs: z.number().nonnegative(),
});
export type VerificationCiDocsOnly = z.infer<typeof VerificationCiDocsOnly>;

/** The headline figures of one change class (§3.3, "By change class"). */
export const VerificationClassRow = z.object({
  changeClass: VerificationChangeClass,
  finishedPrs: Count,
  firstPassRate: Rate,
  costPerVerifiedUsd: z.number().nonnegative().nullable(),
  verifiedMerges: Count,
  escapes: Count,
  escapeRate: z.number().nonnegative().nullable(),
});
export type VerificationClassRow = z.infer<typeof VerificationClassRow>;

/** The headline figures of one origin: the factory's history, or verification's own runs. */
export const VerificationOriginRow = z.object({
  origin: VerificationOrigin,
  finishedPrs: Count,
  firstPassRate: Rate,
  costPerVerifiedUsd: z.number().nonnegative().nullable(),
  fixRoundsMean: z.number().nonnegative().nullable(),
});
export type VerificationOriginRow = z.infer<typeof VerificationOriginRow>;

/** One confirmed outside review tool's findings recorded in the window, by state. */
export const VerificationToolRow = z.object({
  tool: z.string().min(1),
  findings: Count,
  open: Count,
  addressed: Count,
  possiblyAddressed: Count,
  dismissed: Count,
});
export type VerificationToolRow = z.infer<typeof VerificationToolRow>;

/**
 * The page's Outside review heading: the tools a person confirmed, the names seen on the
 * project's pull requests that aren't confirmed (offered, never counted until confirmed), each
 * tool's findings, and the possibly addressed ones a person may confirm.
 */
export const VerificationOutsideView = z.object({
  confirmed: z.array(z.string().min(1)),
  seen: z.array(z.string().min(1)).max(50),
  tools: z.array(VerificationToolRow),
  possiblyAddressed: z
    .array(
      z.object({
        id: Id,
        prNumber: z.int().positive(),
        tool: z.string().nullable(),
        path: z.string().nullable(),
        url: z.string().nullable(),
        /** The tool's text: data, shown, never a prompt. */
        text: z.string().max(VERIFICATION_TEXT_MAX),
      }),
    )
    .max(20),
});
export type VerificationOutsideView = z.infer<typeof VerificationOutsideView>;

export const emptyVerificationOutside = (): VerificationOutsideView => ({
  confirmed: [],
  seen: [],
  tools: [],
  possiblyAddressed: [],
});

/**
 * Kinds of files where two changes Git merges cleanly can still break each other (the factory's
 * clash groups, `clashGroup` in `services/factory/fast-merge.ts`).
 */
export const VerificationClashGroup = z.enum(["dependencies", "migrations"]);
export type VerificationClashGroup = z.infer<typeof VerificationClashGroup>;

/** Most verified pull requests the merge order lists per project. */
export const VERIFICATION_MERGE_ORDER_MAX = 100;

/** Longest file path a merge order entry names; a longer shared path is shared but not named. */
export const VERIFICATION_MERGE_ORDER_PATH_MAX = 1000;

/**
 * One verified pull request in the project's merge order (phase 4b, §3.1 "Merge order"): advice
 * for the person merging, never a merge. Only a pull request whose latest run passed on its
 * current head is listed. Those that share nothing with another come first; those that change
 * the same file or share a clash group are listed one after the other, the older first.
 */
export const VerificationMergeOrderEntry = z.object({
  prNumber: z.int().positive(),
  /** The head its passing run verified. */
  headSha: z.string().min(1),
  /** The earlier pull requests in the order it shares something with (a file or a clash group). */
  after: z
    .array(
      z.object({
        prNumber: z.int().positive(),
        /** Files both change, at most 5. */
        files: z.array(z.string().min(1).max(VERIFICATION_MERGE_ORDER_PATH_MAX)).max(5),
        clashGroup: VerificationClashGroup.nullable(),
      }),
    )
    .max(20),
  /** "merge #a first; #b will then need bringing up to date"; null when it shares nothing. */
  advice: z.string().max(VERIFICATION_TEXT_MAX).nullable(),
  /** Its files weren't read yet, so what it shares isn't known: listed last. */
  filesUnknown: z.boolean(),
});
export type VerificationMergeOrderEntry = z.infer<typeof VerificationMergeOrderEntry>;

/** A person's decision on a fix-forward candidate (`POST …/escapes/:id/decide`, this computer only). */
export const VerificationEscapeDecision = z.strictObject({
  decision: z.enum(["confirm", "dismiss"]),
  /** Why: the problem it fixed (confirm) or why it was a follow-up (dismiss). */
  reason: z.string().trim().min(1).max(VERIFICATION_TEXT_MAX),
  /** With `confirm`: the check that should have caught it. */
  shouldHaveCaught: z.union([VerificationCheckName, z.literal("unknown")]).default("unknown"),
});
export type VerificationEscapeDecision = z.infer<typeof VerificationEscapeDecision>;
