import { createHash } from "node:crypto";
import {
  DASHBOARD_ACK_PATHS_MAX,
  type DashboardAckFile,
  type DashboardItemState,
  type DashboardMergeAck,
  type DashboardMergeMethod,
  type DashboardPrFacts,
  type GithubCheck,
  type GithubPr,
  redactSecrets,
} from "@codeden/contracts";
import { hasWriteAccess, isTrustedAuthor } from "../../services/factory/trust";
import { hardenWithoutVerification } from "../ci-checks";
import { hasUnusualCharacters } from "../unusual-paths";
import { ackFilesOf } from "./ack-files";
import type { DashboardFactoryView } from "./deps";
import { mergeAcknowledgements } from "./merge-rule";
import { protectedPaths, sensitiveAreaPaths, testShape } from "./sensitive";
import type { StoredFiles } from "./store";

/**
 * The facts a pull request's scores are made from (`docs/codeharden-dashboard.md`, "Facts the
 * base reads"): only what the server reads itself. The pull request's title, body, comments,
 * commit messages and review bodies are never read here, so no text in them can move a score's
 * base.
 */
export interface PrFacts {
  /** What the page shows (`DashboardPrFacts`), its text redacted. */
  shown: DashboardPrFacts;
  /** An upstream sync (`isSyncPr`): the owner decides, never a plain merge. */
  sync: boolean;
  /**
   * Whether every CI check the project lists or requires passed on the head, by verification's
   * rule (`harden/ci-answers.ts`); null while that isn't known, absent where nothing answers it.
   */
  ciPassed?: boolean | null;
  /** A linked issue carries the hold label. */
  held: boolean;
  trustedAuthor: boolean;
  /** Approved only by people without write access. */
  approvedByOthersOnly: boolean;
  /** The changed files were read for this head. */
  filesRead: boolean;
  /**
   * Its labels, and the "Sync quarantine" status's text when it has that status, were read for
   * this head: until then it can't be told it isn't an upstream sync.
   */
  labelsRead: boolean;
  /** More paths than were kept: a protected path past the cut can't be ruled out. */
  truncated: boolean;
  /**
   * GitHub's own count of changed files differs from the list read (a short or lagging read):
   * what wasn't listed can't be vouched for.
   */
  filesMismatch: { read: number; github: number } | null;
  /** Changed paths whose names have unusual characters (`harden/unusual-paths.ts`). */
  unusualPaths: number;
  /**
   * A pull request into a hardened fork's working branch on which the sync rule hasn't reported
   * yet (no "Sync quarantine" status): it can't be told it brings no upstream commit.
   */
  syncRuleMissing: boolean;
  /** How a merge from here lands (`DashboardPrFacts.mergeMethod`). */
  mergeMethod: DashboardMergeMethod;
  /** How many protected paths it changes (`shown.protectedPaths` lists the first 200). */
  protectedCount: number;
  /**
   * Every protected or sensitive file, once each, with why (the first 200), and how many in all:
   * the one "Protected and sensitive files" acknowledgement lists them.
   */
  ackFiles: DashboardAckFile[];
  ackFileCount: number;
  /** What a merge asks the person to acknowledge (`merge-rule.ts`), part of the fingerprint. */
  acks: DashboardMergeAck[];
  /** More than 50 files, or more paths than were kept. */
  manyFiles: boolean;
  tests: number;
  source: number;
  docsOnly: boolean;
  /** How many sensitive areas (by label, `shown.sensitive`). */
  sensitiveCount: number;
  recentReverts: number;
  ageDays: number | null;
  staleDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The status the sync rule reports on every pull request into the working branch. */
export const SYNC_QUARANTINE_CHECK = "Sync quarantine";

/**
 * The sync rule's own words, exactly, for a pull request that brings no upstream commit
 * (`scripts/harden/sync-cooldown.sh`, `CD_SHORT` for not-a-sync). Any other text on the "Sync
 * quarantine" status means the quarantine applies to it.
 */
export const QUARANTINE_DOES_NOT_APPLY = "No new upstream commits: the quarantine does not apply.";

/**
 * Is this an upstream-sync pull request? Any of: a `sync/` head branch, a title naming an
 * upstream sync, a `sync-*` label (read with the head's files), the "Sync quarantine" status's
 * text saying the quarantine applies (pass or fail: it brings upstream commits), or that status
 * reporting anything but a pass. The rule covers every pull request that brings upstream
 * commits, whatever its branch is called.
 */
export function isSyncPr(
  pr: Pick<GithubPr, "headBranch" | "title"> & { checks?: { checks: GithubCheck[] } },
  labels: readonly string[] = [],
  quarantine: string | null = null,
): boolean {
  if (pr.headBranch.startsWith("sync/") || /\bupstream[- ]sync\b/i.test(pr.title)) return true;
  if (labels.some((l) => l.toLowerCase().startsWith("sync-"))) return true;
  if (quarantine !== null && quarantine.trim() !== QUARANTINE_DOES_NOT_APPLY) return true;
  return (pr.checks?.checks ?? []).some(
    (c) =>
      c.name === SYNC_QUARANTINE_CHECK &&
      c.status === "completed" &&
      c.conclusion !== null &&
      c.conclusion !== "success" &&
      c.conclusion !== "neutral" &&
      c.conclusion !== "skipped",
  );
}

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);

/**
 * The head's checks as the dashboard counts them. Only a real success is a pass: a skipped or
 * neutral check ran nothing that verified the change, so it is neither passed nor failed, and a
 * pull request whose checks were all skipped has no passed check (no "checks passed", never
 * Ready, the missing-checks cap applies). Without a list, the summary's counts are all there is.
 */
export function countChecks(checks: GithubPr["checks"]): DashboardPrFacts["checks"] {
  if (checks.checks.length === 0) {
    return {
      total: checks.total,
      passed: checks.passed,
      failed: checks.failed,
      pending: checks.pending,
      skipped: 0,
    };
  }
  const out = { total: checks.checks.length, passed: 0, failed: 0, pending: 0, skipped: 0 };
  for (const c of checks.checks) {
    if (c.status !== "completed" || c.conclusion === null) out.pending++;
    else if (c.conclusion === "success") out.passed++;
    else if (FAILED.has(c.conclusion)) out.failed++;
    else out.skipped++;
  }
  return out;
}

/** The latest verdict of each reviewer, ignoring comments and dismissed reviews. */
function latestVerdicts(pr: GithubPr): GithubPr["reviews"] {
  const byAuthor = new Map<string, GithubPr["reviews"][number]>();
  for (const review of pr.reviews) {
    if (review.state !== "approved" && review.state !== "changes_requested") continue;
    byAuthor.set((review.author ?? review.id).toLowerCase(), review);
  }
  return [...byAuthor.values()];
}

/** Text others wrote (a branch, a login, a check's name), as the page may show it. */
const shownText = (text: string, max = 200) => redactSecrets(text).slice(0, max);

/** What else a merge is decided on, beyond what the page shows as counts. */
export interface FingerprintExtra {
  /** The names of the checks that passed, and of those skipped or neutral, sorted. */
  passingChecks: string[];
  skippedChecks: string[];
  /** Who approved (logins, lowercased, sorted): only their hash leaves the server. */
  approvers: string[];
  /** Every reason to acknowledge, with its words and lists. */
  acks: DashboardMergeAck[];
}

/**
 * What a merge is decided on, hashed: the head, the checks as counted and by name, the review
 * state and who approved, mergeability, draft, and each reason to acknowledge with its specifics.
 * The scores are made for this head (`head`), so the same hash means the person saw the same
 * facts, the same reasons and the scores' basis: "lint passed, test skipped" and the other way
 * round differ, as do two different approvers, or a protected-path list that grew.
 */
export function prFingerprint(
  s: Omit<DashboardPrFacts, "fingerprint">,
  extra: FingerprintExtra = { passingChecks: [], skippedChecks: [], approvers: [], acks: [] },
): string {
  const basis = [
    s.headSha,
    s.checks.total,
    s.checks.passed,
    s.checks.failed,
    s.checks.pending,
    s.checks.skipped ?? 0,
    s.failingChecks,
    extra.passingChecks,
    extra.skippedChecks,
    s.reviewDecision,
    s.approvals,
    extra.approvers,
    s.mergeable,
    s.draft,
    s.mergeMethod ?? "merge",
    extra.acks.map((a) => [a.id, a.reason, a.confirm, a.files ?? []]),
  ];
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex").slice(0, 32);
}

export function prFacts(input: {
  pr: GithubPr;
  files: StoredFiles | null;
  factory: DashboardFactoryView;
  trusted: ReadonlySet<string>;
  now: Date;
  /**
   * The project is a hardened fork's checkout (`services/harden/checkout.ts`, or it couldn't be
   * told), where the sync rule reports on every pull request into the repository's default branch
   * (as GitHub answers it, read with the files).
   */
  hardenedFork?: boolean;
  /** `DashboardDeps.ciPassed`'s answer; undefined where nothing answers it. */
  ciPassed?: boolean | null;
}): PrFacts {
  const { files, factory, now } = input;
  // Verification's own commit status is no check of the change: it neither blocks nor allows a
  // merge, and a person sees its verdict on the Verification page.
  const pr = hardenWithoutVerification(input.pr);
  const verdicts = latestVerdicts(pr);
  const approvers = verdicts.filter(
    (r) => r.state === "approved" && hasWriteAccess(r.authorAssociation),
  );
  const approvals = approvers.length;
  const anyApproval = verdicts.some((r) => r.state === "approved");
  const paths = files?.paths ?? [];
  const areas = files ? sensitiveAreaPaths(paths) : [];
  const sensitive = areas.map((a) => a.label);
  const protectedHits = files ? protectedPaths(paths, factory.protectedPaths) : [];
  const shape = testShape(paths);
  // Labels and the sync status's words, read with the files. A head whose checks show the
  // "Sync quarantine" status without its words read yet (the status came after the read) isn't
  // known yet either, unless what was read is that the one shown isn't the rule's own.
  const quarantineShown = pr.checks.checks.some((c) => c.name === SYNC_QUARANTINE_CHECK);
  const foreignOnly = files?.quarantine === null && files.quarantineForeign === true;
  const labelsRead =
    files !== null &&
    files.labels !== undefined &&
    files.quarantine !== undefined &&
    !(quarantineShown && files.quarantine === null && !foreignOnly);
  const opened = pr.createdAt ? Date.parse(pr.createdAt) : null;
  const grouped = files
    ? ackFilesOf(paths, factory.protectedPaths)
    : { files: [] as DashboardAckFile[], count: 0 };
  // A merge commit unless the repository allows only another method (read with the files).
  const mergeMethod: DashboardMergeMethod = files?.mergeMethod ?? "merge";
  const shown: Omit<DashboardPrFacts, "fingerprint"> = {
    number: pr.number,
    url: pr.url,
    headSha: pr.headSha,
    headBranch: shownText(pr.headBranch),
    baseBranch: shownText(pr.baseBranch),
    author: pr.author === null ? null : shownText(pr.author, 100),
    draft: pr.state === "draft",
    checks: countChecks(pr.checks),
    failingChecks: pr.checks.checks
      .filter((c) => c.status === "completed" && c.conclusion !== null && FAILED.has(c.conclusion))
      .map((c) => shownText(c.name))
      .slice(0, 20),
    reviewDecision: pr.reviewDecision,
    approvals,
    mergeable: pr.mergeable,
    additions: files?.additions ?? null,
    deletions: files?.deletions ?? null,
    changedFiles: files?.changedFiles ?? null,
    sensitive,
    protectedPaths: protectedHits.slice(0, DASHBOARD_ACK_PATHS_MAX).map((p) => shownText(p, 300)),
    mergeMethod,
    openedAt: pr.createdAt,
  };
  const facts: PrFacts = {
    shown: { ...shown, fingerprint: "" },
    sync: isSyncPr(pr, files?.labels ?? [], files?.quarantine ?? null),
    ...(input.ciPassed === undefined ? {} : { ciPassed: input.ciPassed }),
    held: pr.linkedIssues.some((n) => factory.heldIssueNumbers.has(n)),
    trustedAuthor: isTrustedAuthor(pr.author, input.trusted),
    approvedByOthersOnly: anyApproval && approvals === 0,
    filesRead: files !== null,
    labelsRead,
    truncated: files?.truncated ?? false,
    filesMismatch:
      files?.reported !== undefined && files.reported !== files.changedFiles
        ? { read: files.changedFiles, github: files.reported }
        : null,
    unusualPaths: paths.filter(hasUnusualCharacters).length,
    // Into the working branch of a hardened fork, the sync rule reports on every pull request at
    // once; until it has (by the GitHub Actions app: a status anyone else posted doesn't count),
    // it can't be told this one brings no upstream commit. The working branch is the repository's
    // default branch as GitHub answers it, never a project field an agent can change; unread, every
    // pull request counts as into it.
    syncRuleMissing:
      files !== null &&
      input.hardenedFork === true &&
      (files.defaultBranch === undefined || pr.baseBranch === files.defaultBranch) &&
      (files.quarantine ?? null) === null &&
      (!quarantineShown || foreignOnly),
    mergeMethod,
    protectedCount: protectedHits.length,
    ackFiles: grouped.files,
    ackFileCount: grouped.count,
    acks: [],
    manyFiles: (files?.changedFiles ?? 0) > 50 || (files?.truncated ?? false),
    tests: shape.tests,
    source: shape.source,
    docsOnly: shape.docsOnly,
    sensitiveCount: sensitive.length,
    recentReverts: factory.recentReverts,
    ageDays: opened === null ? null : Math.max(0, (now.getTime() - opened) / DAY_MS),
    staleDays: Math.max(0, (now.getTime() - Date.parse(pr.updatedAt)) / DAY_MS),
  };
  // The reasons to acknowledge come from these facts alone, and go into the fingerprint with
  // their words and lists: a reason that changes at the same head changes what was seen.
  facts.acks = mergeAcknowledgements(facts);
  const named = (pick: (c: GithubCheck) => boolean) =>
    pr.checks.checks
      .filter(pick)
      .map((c) => c.name)
      .sort();
  const fingerprint = prFingerprint(shown, {
    passingChecks: named((c) => c.status === "completed" && c.conclusion === "success"),
    skippedChecks: named(
      (c) =>
        c.status === "completed" &&
        c.conclusion !== null &&
        c.conclusion !== "success" &&
        !FAILED.has(c.conclusion),
    ),
    approvers: approvers.map((r) => (r.author ?? r.id).toLowerCase()).sort(),
    acks: facts.acks,
  });
  facts.shown = { ...shown, fingerprint };
  return facts;
}

/** Where a pull request stands, most pressing first. */
export function prState(f: PrFacts, factoryWorking: boolean): DashboardItemState {
  const s = f.shown;
  if (s.draft) return "draft";
  // The factory is still on it (building, verifying, watching): a failing check, a conflict or
  // requested changes are what it is working through, not yet a person's (the factory raises its
  // own need when it stops). The row's chips still show them.
  if (factoryWorking) return "in_progress";
  if (s.mergeable === "conflicting") return "conflicts";
  if (s.checks.failed > 0) return "failing";
  if (s.reviewDecision === "changes_requested") return "changes_requested";
  if (s.checks.pending > 0) return "checks_pending";
  if (s.reviewDecision === "review_required") return "review_required";
  // Ready only with at least one check that really succeeded (skipped and neutral ones don't
  // count) and a clean merge GitHub has confirmed; otherwise it waits on a person to look.
  if (s.checks.passed === 0 || s.mergeable !== "mergeable") return "waiting";
  // What ran has passed, but that isn't known (null) or found to be all of CI.
  if (f.ciPassed === null || f.ciPassed === false) return "waiting";
  return "ready";
}

/**
 * Whether a pull request waits on a person: a sync always does (the owner's decision); a draft or
 * one the factory is still working on doesn't; otherwise one that is ready, needs a review, has
 * changes requested, a failing check or conflicts, or that nothing verified, does. Checks still
 * running wait on CI.
 */
export function prNeedsYou(f: PrFacts, state: DashboardItemState): boolean {
  if (f.sync) return true;
  return (
    state === "ready" ||
    state === "waiting" ||
    state === "review_required" ||
    state === "changes_requested" ||
    state === "failing" ||
    state === "conflicts"
  );
}
