import type { VerificationTrackedCheck, VerificationTrackState } from "@codeden/contracts";
import { SYNC_QUARANTINE_CHECK } from "../../dashboard/facts";
import { ACTIONS_BOT_LOGIN } from "../../dashboard/services-deps";
import { VERIFICATION_STATUS_CONTEXT } from "../ci";
import type { ExpectedJobs } from "../ci-filters";
import { fixedParts, type Matcher, templateMatcher } from "../ci-patterns";
import { TOO_LONG } from "../ci-reader";
import type { TrackCheckRun, TrackHead, TrackWorkflowRun } from "./ports";

/**
 * Every check on one head as GitHub reports it (`docs/codeharden-verification-page.md`, "Every
 * check on a head"): the check runs and commit statuses, whatever they are called, plus the jobs
 * the head's own workflows define that never reported. Pure.
 */

/** A shape both a check run and a job have. */
interface RunLike {
  status: string;
  conclusion: string | null;
}

/** GitHub's status and conclusion as one state. Neutral ran nothing that verified, so no pass. */
export function stateOf(r: RunLike): VerificationTrackState {
  if (r.status !== "completed") {
    if (r.status === "in_progress") return "running";
    return r.status === "waiting" || r.status === "action_required" ? "waiting" : "queued";
  }
  switch (r.conclusion) {
    case "success":
      return "passed";
    case "skipped":
    case "neutral":
      return "skipped";
    case "cancelled":
    case "stale":
      return "cancelled";
    default:
      return "failed";
  }
}

export const isActive = (s: VerificationTrackState) =>
  s === "queued" || s === "waiting" || s === "running";
export const isBad = (s: VerificationTrackState) => s === "failed" || s === "cancelled";

/** `Test (${{ matrix.shard }}/3)` as shown: `Test (…/3)`. */
const shown = (name: string) => fixedParts(name.slice(0, 1_000)).join("…").slice(0, 300);

export interface HeadContext {
  /** The event whose workflows are expected here. */
  event: "pull_request" | "push";
  /**
   * The jobs of those workflows (`expectedJobs`); null: GitHub didn't give the files this time,
   * so the reading isn't settled and is made again; `TOO_LONG`: they can't be read.
   */
  expected: ExpectedJobs | typeof TOO_LONG | null;
  /** The base branch's files were read, though this pull request changes some of them. */
  baseOnly: boolean;
  /** The confirmed CI check names (`ciChecks`), expected on a pull request. */
  listed: readonly string[];
  draft: boolean;
  /** Only documentation changed; null when the file list isn't known. */
  docsOnly: boolean | null;
  /** The branch pull requests are expected to merge into, and this one's. */
  defaultBranch: string;
  baseBranch: string | null;
  /** An upstream sync, and whether its second review approved it. */
  sync: boolean;
  approved: boolean;
  /** The head may still get its first reports (nothing is called missing yet). */
  young: boolean;
  /** The pull request conflicts with its base: GitHub starts no `pull_request` workflow on it. */
  conflicting: boolean;
}

/** The row that says what isn't known because the workflow files weren't read. */
const FILES_UNREAD = "Workflow files";

const ACTIONS_APP = "github-actions";

function whySkipped(
  run: TrackCheckRun,
  workflow: TrackWorkflowRun | undefined,
  siblings: readonly TrackCheckRun[],
  c: HeadContext,
): string {
  if (run.conclusion === "neutral") return "It reported neither a pass nor a failure.";
  if (run.app !== ACTIONS_APP) return `Skipped by ${run.app ?? "the app that reports it"}.`;
  if (workflow?.event === "push") {
    return "Its condition leaves it out on a push: it runs on pull requests.";
  }
  if (c.docsOnly) return "Only documentation changed.";
  if (c.draft) return "The pull request is a draft: it runs once it is ready for review.";
  if (c.baseBranch !== null && c.baseBranch !== c.defaultBranch) {
    return `It runs for pull requests into ${c.defaultBranch}; this one goes into ${c.baseBranch}.`;
  }
  if (siblings.some((s) => s.id !== run.id && isBad(stateOf(s)))) {
    return "A job before it failed or was cancelled.";
  }
  return "Its condition in the workflow wasn't met.";
}

/** The newest report of each check: the same job of the same workflow and event, run again. */
function newest(
  head: TrackHead,
  suites: ReadonlyMap<number, TrackWorkflowRun>,
  keep: (w: TrackWorkflowRun | undefined) => boolean,
): TrackCheckRun[] {
  const byKey = new Map<string, TrackCheckRun>();
  for (const r of head.runs) {
    const w = r.suiteId === null ? undefined : suites.get(r.suiteId);
    if (!keep(w)) continue;
    const key = JSON.stringify([r.app, w?.path ?? null, w?.event ?? null, r.name]);
    const seen = byKey.get(key);
    if (!seen || r.id > seen.id) byKey.set(key, r);
  }
  return [...byKey.values()];
}

const row = (
  name: string,
  state: VerificationTrackState,
  more: Partial<VerificationTrackedCheck> = {},
): VerificationTrackedCheck => ({
  name: shown(name),
  group: null,
  state,
  why: null,
  url: null,
  startedAt: null,
  finishedAt: null,
  attempt: null,
  ...more,
});

/** Every check of the head, failures first, then what is missing or running, then by name. */
export function headChecksOf(head: TrackHead, c: HeadContext): VerificationTrackedCheck[] {
  const suites = new Map(
    head.workflows.flatMap((w) => (w.suiteId === null ? [] : [[w.suiteId, w] as const])),
  );
  // A release's commit is the branch's head: the hourly and nightly workflows, and those a person
  // starts, report there too without being about it.
  const keep = (w: TrackWorkflowRun | undefined) =>
    !(w && c.event === "push" && (w.event === "schedule" || w.event === "workflow_dispatch"));
  const runs = newest(head, suites, keep);
  const out: VerificationTrackedCheck[] = runs.map((r) => {
    const w = r.suiteId === null ? undefined : suites.get(r.suiteId);
    const state = stateOf(r);
    return row(r.name, state, {
      group: (w?.name ?? r.app)?.slice(0, 300) ?? null,
      why:
        state === "skipped"
          ? whySkipped(
              r,
              w,
              runs.filter((x) => x.suiteId === r.suiteId),
              c,
            )
          : state === "waiting"
            ? "Waiting for an approval on GitHub."
            : null,
      url: r.url,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      attempt: w?.attempt ?? null,
    });
  });

  // The newest status of each context; the rule's own only from its workflow's token, and never
  // verification's own status, which is this page's answer and not a check of the head.
  const contexts = new Set<string>();
  for (const s of head.statuses) {
    if (s.context === VERIFICATION_STATUS_CONTEXT || contexts.has(s.context)) continue;
    if (s.context === SYNC_QUARANTINE_CHECK && s.creator !== ACTIONS_BOT_LOGIN) continue;
    contexts.add(s.context);
    const pending = s.state === "pending";
    out.push(
      row(s.context, pending ? "running" : s.state === "success" ? "passed" : "failed", {
        why: s.description?.slice(0, 500) || null,
        url: s.url,
        finishedAt: pending ? null : s.at,
      }),
    );
  }

  // Expected, and nothing by that name: filtered out, still to come, or missing.
  const reported = new Set([...runs.map((r) => r.name), ...contexts]);
  // GitHub reports a job only once the jobs it needs have ended, so while its workflow (`path`;
  // any workflow when it isn't known) still runs, it waits for them.
  const going = head.workflows.filter((w) => keep(w) && isActive(stateOf(w)));
  const absent = (name: string, group: string | null, path: string | null) => {
    const waits = going.some((w) => path === null || (w.path === path && w.event === c.event));
    out.push(
      row(name, waits || (c.young && !c.conflicting) ? "queued" : "missing", {
        group,
        why: waits
          ? "It waits for other jobs of its workflow."
          : c.conflicting
            ? "The pull request conflicts with its base branch, so CI can't run."
            : c.young
              ? "It hasn't reported yet."
              : "It was expected on this commit and never reported.",
      }),
    );
  };
  const covered: Matcher[] = [];
  const expected = c.expected === TOO_LONG ? null : c.expected;
  for (const job of expected?.jobs ?? []) {
    const isJob = templateMatcher(job.name);
    covered.push(isJob);
    if (job.runs === "unknown" || [...reported].some(isJob)) continue;
    if (job.runs === "yes") absent(job.name, job.workflow, job.path);
    else {
      out.push(
        row(job.name, "skipped", {
          group: job.workflow,
          why: "Its workflow's path or branch filter leaves this change out.",
        }),
      );
    }
  }
  for (const name of c.listed) {
    if (reported.has(name) || covered.some((isJob) => isJob(name))) continue;
    absent(name, null, null);
  }
  for (const path of expected?.unreadable ?? []) {
    out.push(
      row(path, "missing", {
        why: "This workflow file couldn't be read, so its checks aren't known.",
      }),
    );
  }
  if (c.expected === null) {
    out.push(
      row(FILES_UNREAD, "queued", {
        why: "They couldn't be read from GitHub, so a missing check wouldn't show. They are asked for again.",
      }),
    );
  } else if (c.expected === TOO_LONG || c.baseOnly) {
    out.push(
      row(FILES_UNREAD, "missing", {
        why:
          c.expected === TOO_LONG
            ? "They couldn't be read in the time allowed, so a missing check wouldn't show."
            : "This pull request comes from outside and changes workflow files. Those of its base branch were read, so a check only its own files define shows once it reports.",
      }),
    );
  }
  // A workflow GitHub couldn't start reports no job at all.
  for (const w of head.workflows) {
    if (w.conclusion !== "startup_failure" || !keep(w)) continue;
    if (out.some((o) => o.group === w.name)) continue;
    out.push(
      row(w.name, "missing", {
        group: w.name,
        why: "GitHub couldn't start this workflow, so it checked nothing.",
        url: w.url,
        attempt: w.attempt,
      }),
    );
  }
  if (c.sync && !contexts.has(SYNC_QUARANTINE_CHECK)) {
    if (c.approved) absent(SYNC_QUARANTINE_CHECK, null, "");
    else {
      out.push(
        row(SYNC_QUARANTINE_CHECK, "skipped", {
          why: "It is reported once the second review has approved the sync.",
        }),
      );
    }
  }
  return out.sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name));
}

const RANK: Record<VerificationTrackState, number> = {
  failed: 0,
  cancelled: 1,
  missing: 2,
  waiting: 3,
  running: 4,
  queued: 5,
  passed: 6,
  not_recorded: 7,
  skipped: 8,
};
const rank = (s: VerificationTrackState) => RANK[s];

/** Nothing on the head is still going or may still come. */
export function isSettled(checks: readonly VerificationTrackedCheck[]): boolean {
  return checks.length > 0 && !checks.some((c) => isActive(c.state));
}
