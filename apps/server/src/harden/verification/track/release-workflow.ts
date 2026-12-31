import { isActive, isBad, stateOf } from "./checks";
import type { TrackJob, TrackWorkflowRun } from "./ports";
import {
  RELEASE_WORKFLOW,
  RELEASE_WORKFLOW_JOBS,
  RELEASE_WORKFLOW_STEPS,
  type ReleaseWorkflowStep,
} from "./release-jobs";
import { fromJob, jobState, type Step, step } from "./release-step";

/**
 * The steps of a release made by the release workflow
 * (`docs/codeharden-verification-page.md`, "Which job is which step"). A real run has every one
 * of its jobs, so one that was skipped or never came is a gap, whatever is published.
 */

export const isReleaseWorkflow = (run: TrackWorkflowRun) =>
  run.path.endsWith(`/${RELEASE_WORKFLOW}`);

const LEFT_OUT = "A job before it didn't pass, or its condition left it out.";
const NEVER = "The release workflow never ran this job.";

/** The workflow's job of that name: one that ran before one that was skipped. */
export function workflowJob(jobs: readonly TrackJob[], name: string): TrackJob | undefined {
  const own = jobs.filter((j) => j.name === name);
  return own.find((j) => jobState(j) !== "skipped") ?? own[0];
}

function one(row: ReleaseWorkflowStep, job: TrackJob | undefined): Step {
  const { id, label, group } = row;
  if (!job) return step(id, label, group, "missing", { why: NEVER });
  const state = jobState(job);
  if (state === "skipped") return step(id, label, group, state, { ...fromJob(job), why: LEFT_OUT });
  if (!row.inner) return step(id, label, group, state, fromJob(job));
  const inner = job.steps.find((s) => s.name === row.inner);
  if (!inner) {
    if (isActive(state)) return step(id, label, group, state, fromJob(job));
    return step(id, label, group, "missing", {
      url: job.url,
      why: `Its job has no step "${row.inner}".`,
    });
  }
  const own = stateOf(inner);
  return step(id, label, group, own, {
    ...fromJob(job),
    startedAt: inner.startedAt,
    finishedAt: inner.finishedAt,
    ...(own === "skipped" ? { why: "An earlier step of its job didn't pass." } : {}),
  });
}

/** The steps read from the workflow's jobs alone, by id. */
export function workflowSteps(jobs: readonly TrackJob[]): Map<string, Step> {
  const steps = new Map<string, Step>();
  for (const { name } of RELEASE_WORKFLOW_JOBS) {
    const rows = RELEASE_WORKFLOW_STEPS.filter((r) => r.job === name);
    const job = workflowJob(jobs, name);
    const own = rows.map((r) => one(r, job));
    // A job that failed outside the steps named here (its set-up, its upload) still failed.
    const [first] = own;
    if (first && job && isBad(jobState(job)) && !own.some((s) => isBad(s.state))) {
      const failed = job.steps.find((s) => isBad(stateOf(s)));
      Object.assign(first, fromJob(job), {
        state: jobState(job),
        why: failed ? `Its job failed at "${failed.name}".` : null,
      });
    }
    for (const s of own) steps.set(s.id, s);
  }
  return steps;
}

/**
 * The publishing jobs whose step says "passed" because npm or GitHub has the release, although
 * the job itself was skipped or never ran.
 */
export function unprovenJobs(steps: readonly Step[], jobs: readonly TrackJob[]): Step[] {
  return RELEASE_WORKFLOW_JOBS.flatMap(({ name, publishes }) => {
    if (!publishes || steps.find((s) => s.id === publishes)?.state !== "passed") return [];
    const job = workflowJob(jobs, name);
    if (job && jobState(job) !== "skipped") return [];
    const more = job ? { ...fromJob(job), why: LEFT_OUT } : { why: NEVER };
    return [step(`job:${name}`, name, "pipeline", job ? "skipped" : "missing", more)];
  });
}
