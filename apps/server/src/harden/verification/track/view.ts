import type {
  GithubPr,
  VerificationHeadChecks,
  VerificationNightly,
  VerificationPrHead,
  VerificationRelease,
  VerificationReleaseView,
  VerificationSyncView,
  VerificationTrackedCheck,
} from "@codeden/contracts";
import { SYNC_QUARANTINE_CHECK } from "../../dashboard/facts";
import { isActive, isBad } from "./checks";

/** What the page shows of the releases, the nightly runs and the syncs. Pure. */

/** Both sides are out: npm has it and GitHub has the release with its files. */
const isOut = (r: VerificationRelease) =>
  ["npm_publish", "github_release"].every(
    (id) => r.steps.find((s) => s.id === id)?.state === "passed",
  );

/**
 * The releases, newest first. A failed or partly published one waits for a person until a newer
 * release is out: publishing the older one then would only move people back.
 */
export function releaseViews(
  releases: readonly VerificationRelease[],
  checksOf: (sha: string) => VerificationHeadChecks | null,
  max: number,
): VerificationReleaseView[] {
  const sorted = [...releases].sort((a, b) => b.tag.localeCompare(a.tag));
  return sorted.slice(0, max).map((r, i) => {
    // The oldest of the newer ones that are out: the one that made this one history.
    const supersededBy = sorted.slice(0, i).reverse().find(isOut)?.tag ?? null;
    return {
      ...r,
      supersededBy,
      needsYou: supersededBy === null && (r.state === "failed" || r.state === "partly_published"),
      todo: supersededBy === null ? r.todo : null,
      checks: checksOf(r.commit),
    };
  });
}

/** The labels the sync reviews set (`scripts/harden/sync-review.sh`). */
const APPROVED = "sync-approved";
const NEEDS_REVIEW = "sync-needs-review";
const HOLD = "sync-hold";

/**
 * Where a sync stands in its own process. The labels are the second review's verdict and the
 * owner's hold; the merge is `sync-merge.sh`'s, on the owner's yes, and nothing here stands in
 * for it.
 */
function syncState(
  pr: GithubPr,
  checks: VerificationHeadChecks | null,
  ciPassed: boolean | null,
): Pick<VerificationSyncView, "state" | "stage"> {
  if (pr.state === "merged") return { state: "merged", stage: "Merged." };
  if (pr.state === "closed") return { state: "closed", stage: "Closed without a merge." };
  if (!checks) return { state: "running", stage: "Its checks haven't been read yet." };
  const has = (label: string) => checks.labels.includes(label);
  const ci = checks.checks.filter((c) => c.name !== SYNC_QUARANTINE_CHECK);
  const quarantine = checks.checks.find((c) => c.name === SYNC_QUARANTINE_CHECK);
  if (has(HOLD)) return { state: "on_hold", stage: "On hold: the owner's `sync-hold` label." };
  const bad = ci.filter((c) => isBad(c.state));
  if (bad.length > 0) {
    const names = bad.slice(0, 3).map((c) => c.name);
    const more = bad.length > names.length ? ` and ${bad.length - names.length} more` : "";
    return { state: "failed", stage: `Failed: ${names.join(", ")}${more}.` };
  }
  const going = ci.filter((c) => isActive(c.state)).length;
  if (going > 0) {
    return { state: "running", stage: `${going} check${going === 1 ? "" : "s"} still going.` };
  }
  if (has(NEEDS_REVIEW) && !has(APPROVED)) {
    return {
      state: "needs_you",
      stage: "The review asks the owner to look (`sync-needs-review`).",
    };
  }
  if (has(APPROVED)) {
    if (quarantine && quarantine.state !== "passed") {
      const why = quarantine.why ? `: ${quarantine.why}` : "";
      return { state: "running", stage: `Approved; the quarantine isn't over${why}`.slice(0, 500) };
    }
    const missing = ci.filter((c) => c.state === "missing").map((c) => c.name);
    if (ciPassed !== true && missing.length > 0) {
      const names = missing.slice(0, 3).join(", ");
      const more = missing.length > 3 ? ` and ${missing.length - 3} more` : "";
      const stage = `Approved; missing on its head: ${names}${more}.`;
      return { state: "running", stage: stage.slice(0, 500) };
    }
    if (ciPassed === false) {
      return { state: "running", stage: "Approved; a CI check it needs hasn't passed yet." };
    }
    if (ciPassed === null) {
      return { state: "running", stage: "Approved; whether its CI passed isn't known yet." };
    }
    return { state: "needs_you", stage: "Approved by the review: the owner decides the merge." };
  }
  if (pr.state === "draft") return { state: "running", stage: "A draft; not under review yet." };
  return { state: "running", stage: "Waiting for its second review." };
}

function syncReviews(
  pr: GithubPr,
  checks: VerificationHeadChecks | null,
): VerificationSyncView["reviews"] {
  const labels = checks?.labels ?? [];
  const verdict = labels.includes(APPROVED)
    ? "approved"
    : labels.includes(NEEDS_REVIEW)
      ? "asks the owner to look"
      : "none yet";
  return [
    { name: "Second sync review", verdict, at: null, url: null },
    ...pr.reviews.map((r) => ({
      name: (r.author ?? "someone").slice(0, 200),
      verdict: r.state.replaceAll("_", " "),
      at: r.submittedAt,
      url: r.url,
    })),
  ].slice(0, 30);
}

/** The open syncs, and those that ended since `from`, newest change first. */
export function syncViews(
  open: readonly GithubPr[],
  ended: readonly GithubPr[],
  isSync: (pr: GithubPr) => boolean,
  checksOf: (sha: string) => VerificationHeadChecks | null,
  from: string,
  ciPassed: (pr: GithubPr) => boolean | null,
): VerificationSyncView[] {
  const recent = ended.filter(
    (p) => Date.parse(p.mergedAt ?? p.closedAt ?? p.updatedAt) >= Date.parse(from),
  );
  const newest = (list: readonly GithubPr[]) =>
    list.filter(isSync).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return [...newest(open), ...newest(recent)].slice(0, 50).map((pr) => {
    const checks = pr.headSha ? checksOf(pr.headSha) : null;
    return {
      prNumber: pr.number,
      title: pr.title,
      url: pr.url,
      headSha: pr.headSha,
      ...syncState(pr, checks, ciPassed(pr)),
      reviews: syncReviews(pr, checks),
      updatedAt: pr.updatedAt,
      checks,
    };
  });
}

/** Ended pull requests listed with the open ones. */
const ENDED_PRS = 20;

/**
 * Every open pull request, then those that ended since `from` and whose head was read, newest
 * change first; the syncs have their own list.
 */
export function prHeads(
  open: readonly GithubPr[],
  ended: readonly GithubPr[],
  isSync: (pr: GithubPr) => boolean,
  checksOf: (sha: string) => VerificationHeadChecks | null,
  from: string,
  ciPassed: (pr: GithubPr) => boolean | null,
): VerificationPrHead[] {
  const newest = (list: readonly GithubPr[]) =>
    list
      .filter((p) => !isSync(p))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const recent = newest(ended)
    .filter((p) => Date.parse(p.mergedAt ?? p.closedAt ?? p.updatedAt) >= Date.parse(from))
    .filter((p) => p.headSha && checksOf(p.headSha))
    .slice(0, ENDED_PRS);
  return [...newest(open), ...recent].map((pr) => {
    const counts: VerificationPrHead["counts"] = {};
    for (const c of (pr.headSha && checksOf(pr.headSha)?.checks) || []) {
      counts[c.state] = (counts[c.state] ?? 0) + 1;
    }
    const { number: prNumber, title, url, headSha, state } = pr;
    const live = state === "open" || state === "draft";
    return {
      prNumber,
      title,
      url,
      headSha,
      state,
      counts,
      ciPassed: live ? ciPassed(pr) : null,
    };
  });
}

/**
 * The nightly suites on a pull request's list: they never run there, so each says so, with how
 * the last night went on the branch.
 */
export function nightlyRows(
  last: VerificationNightly | null,
  branch: string,
): VerificationTrackedCheck[] {
  if (!last) return [];
  return last.jobs
    .filter((j) => !/^Report\b/.test(j.name))
    .map((j) => ({
      ...j,
      state: "skipped" as const,
      why: `Runs nightly on ${branch}, not on pull requests. The last run there: ${j.state.replaceAll("_", " ")}.`,
      startedAt: null,
      finishedAt: null,
    }));
}
