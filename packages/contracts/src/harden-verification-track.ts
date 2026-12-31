import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * What the Verification page follows on GitHub beside its own runs
 * (`docs/codeharden-verification-page.md`, "Releases, nightly runs and syncs"): every check on a
 * head, the project's releases step by step, the nightly end-to-end runs, and the upstream sync
 * pull requests. GitHub is the source of truth: these are what it reported, never a judgement of
 * verification's own, and nothing here decides a merge or a release.
 */

/**
 * Where one check or release step stands. Only `passed` is a pass: `skipped` says why it didn't
 * run, `missing` was expected and never reported, `not_recorded` happened (or didn't) somewhere
 * GitHub has no record of, such as a publish from a terminal.
 */
export const VerificationTrackState = z.enum([
  "queued",
  "waiting",
  "running",
  "passed",
  "failed",
  "cancelled",
  "skipped",
  "missing",
  "not_recorded",
]);
export type VerificationTrackState = z.infer<typeof VerificationTrackState>;

/** One check on a head (a check run, a commit status, or an expected one that never reported). */
export const VerificationTrackedCheck = z.object({
  name: z.string().min(1).max(300),
  /** The workflow or the app it belongs to; null for a commit status. */
  group: z.string().max(300).nullable(),
  state: VerificationTrackState,
  /** Why it was skipped, is missing or waits; null when there is nothing to explain. */
  why: z.string().max(500).nullable(),
  /** Its job or details page on GitHub. */
  url: z.string().max(2000).nullable(),
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
  /** The workflow run's attempt; null for anything but GitHub Actions. */
  attempt: z.int().positive().nullable(),
});
export type VerificationTrackedCheck = z.infer<typeof VerificationTrackedCheck>;

/** Every check on one head, as last read from GitHub (`head_checks.recorded`, once settled). */
export const VerificationHeadChecks = z.object({
  projectId: Id,
  headSha: z.string().min(1),
  /** The pull request it is the head of; null for a release's commit. */
  prNumber: z.int().positive().nullable(),
  readAt: Timestamp,
  /** Nothing is queued, waiting or running, and nothing expected may still report. */
  settled: z.boolean(),
  checks: z.array(VerificationTrackedCheck).max(500),
  /** The pull request is an upstream sync, and its labels then; empty otherwise. */
  sync: z.boolean().default(false),
  labels: z.array(z.string().max(100)).max(100).default([]),
  /**
   * What the app's GitHub sync said of the pull request at this reading, hashed: while it still
   * says that, a settled head isn't read again after a restart. Null for a release's commit.
   */
  seen: z.string().max(100).nullable().default(null),
});
export type VerificationHeadChecks = z.infer<typeof VerificationHeadChecks>;

/** `pipeline`: the release workflow's own checks. `other` is a job no step names; it isn't required. */
export const VerificationReleaseStepGroup = z.enum([
  "checks",
  "pipeline",
  "package",
  "npm",
  "installers",
  "github",
  "other",
]);
export type VerificationReleaseStepGroup = z.infer<typeof VerificationReleaseStepGroup>;

/** One step of a release. */
export const VerificationReleaseStep = z.object({
  /** Stable: `ci`, `npm_publish`, `installers_macos_signing`, or `job:<name>` for an unknown job. */
  id: z.string().min(1).max(320),
  label: z.string().min(1).max(300),
  group: VerificationReleaseStepGroup,
  state: VerificationTrackState,
  why: z.string().max(500).nullable(),
  url: z.string().max(2000).nullable(),
  startedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
  attempt: z.int().positive().nullable(),
});
export type VerificationReleaseStep = z.infer<typeof VerificationReleaseStep>;

/**
 * Where a release stands. `partly_published`: npm has it and the installers are missing, or the
 * reverse. `incomplete`: nothing failed, but a check never reported or was skipped (or nothing was
 * published), so it isn't a pass.
 */
export const VerificationReleaseState = z.enum([
  "running",
  "passed",
  "failed",
  "partly_published",
  "incomplete",
]);
export type VerificationReleaseState = z.infer<typeof VerificationReleaseState>;

/** One release as last read (`release.recorded`; the newest record of a tag stands). */
export const VerificationRelease = z.object({
  projectId: Id,
  tag: z.string().min(1).max(200),
  version: z.string().min(1).max(200),
  commit: z.string().min(1),
  /** The released code: the release commit's first parent; null when GitHub gave none. */
  codeCommit: z.string().min(1).nullable(),
  taggedAt: Timestamp,
  startedBy: z.object({
    login: z.string().max(100).nullable(),
    /** The release workflow, or `release.sh` in a terminal. */
    how: z.enum(["workflow", "terminal"]),
  }),
  state: VerificationReleaseState,
  /** The label of the step it failed at, or of the side that is missing; null otherwise. */
  failedStep: z.string().max(300).nullable(),
  /** What to do about it; null when there is nothing to do. */
  todo: z.string().max(1000).nullable(),
  steps: z.array(VerificationReleaseStep).max(200),
  /** Its newest dry run, which publishes nothing and never changes `state`; null without one. */
  rehearsal: z
    .object({
      state: VerificationTrackState,
      startedBy: z.string().max(100).nullable(),
      startedAt: Timestamp,
      url: z.string().max(2000).nullable(),
    })
    .nullable()
    .default(null),
  /** The release's page on GitHub; null while it has none. */
  url: z.string().max(2000).nullable(),
  /** When something last happened to it, by GitHub's and npm's times. */
  lastActivityAt: Timestamp,
});
export type VerificationRelease = z.infer<typeof VerificationRelease>;

/** `release.removed`: a release whose tag GitHub no longer lists. */
export const VerificationReleaseRemoved = z.object({
  projectId: Id,
  tag: z.string().min(1).max(200),
});
export type VerificationReleaseRemoved = z.infer<typeof VerificationReleaseRemoved>;

/** One attempt of a nightly end-to-end run (`nightly.recorded`, once per run and attempt). */
export const VerificationNightly = z.object({
  projectId: Id,
  runId: z.int().positive(),
  attempt: z.int().positive(),
  headSha: z.string().min(1),
  /** `schedule`, or `workflow_dispatch` when a person started it. */
  event: z.string().max(100),
  startedBy: z.string().max(100).nullable(),
  state: VerificationTrackState,
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  url: z.string().max(2000).nullable(),
  jobs: z.array(VerificationTrackedCheck).max(100),
});
export type VerificationNightly = z.infer<typeof VerificationNightly>;

/** A release on the page: the record, whether it waits for a person, and its commit's checks. */
export const VerificationReleaseView = VerificationRelease.extend({
  needsYou: z.boolean(),
  /** The newer published release that makes this one's gaps history; null when there is none. */
  supersededBy: z.string().nullable(),
  /** Every check on the release's commit; null until read. */
  checks: VerificationHeadChecks.nullable(),
});
export type VerificationReleaseView = z.infer<typeof VerificationReleaseView>;

/**
 * An upstream sync pull request, tracked only: its own rules decide its merge
 * (`scripts/harden/sync-merge.sh`), never this page.
 */
export const VerificationSyncView = z.object({
  prNumber: z.int().positive(),
  title: z.string(),
  url: z.string(),
  headSha: z.string().nullable(),
  /** `running`: checks or reviews are under way; `needs_you`: it waits for the owner. */
  state: z.enum(["running", "failed", "needs_you", "on_hold", "merged", "closed"]),
  /** Where it stands in its own process, in words. */
  stage: z.string().max(500),
  reviews: z
    .array(
      z.object({
        name: z.string().max(200),
        verdict: z.string().max(200),
        at: Timestamp.nullable(),
        url: z.string().nullable(),
      }),
    )
    .max(30),
  updatedAt: Timestamp,
  checks: VerificationHeadChecks.nullable(),
});
export type VerificationSyncView = z.infer<typeof VerificationSyncView>;

/**
 * A pull request on the page's list of heads: how many of its head's checks stand where. The
 * checks themselves are asked for when it is opened (`VerificationPrChecks`).
 */
export const VerificationPrHead = z.object({
  prNumber: z.int().positive(),
  title: z.string(),
  url: z.string(),
  headSha: z.string().nullable(),
  state: z.enum(["draft", "open", "merged", "closed"]),
  /** Checks by state; empty until the head was read. */
  counts: z.partialRecord(VerificationTrackState, z.int().nonnegative()),
  /**
   * Whether every CI check the project lists or requires passed on the head of an open pull
   * request, the same answer the Dashboard's merge rule uses; null while it isn't known.
   */
  ciPassed: z.boolean().nullable().default(null),
});
export type VerificationPrHead = z.infer<typeof VerificationPrHead>;

/** `GET …/verification/projects/:id/prs/:n/checks`: every check on the pull request's head. */
export const VerificationPrChecks = z.object({
  projectId: Id,
  prNumber: z.int().positive(),
  checks: VerificationHeadChecks.nullable(),
  /** Why GitHub couldn't be read now (what is shown is then the last reading); null otherwise. */
  problem: z.string().nullable(),
});
export type VerificationPrChecks = z.infer<typeof VerificationPrChecks>;
