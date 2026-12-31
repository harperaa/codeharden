import type { VerificationReleaseStep, VerificationTrackState } from "@codeden/contracts";
import { stateOf } from "./checks";
import type { TrackJob } from "./ports";

/** One step of a release, and what a job says of it. */

export type Step = VerificationReleaseStep;

export const step = (
  id: string,
  label: string,
  group: Step["group"],
  state: VerificationTrackState,
  more: Partial<Step> = {},
): Step => ({
  id,
  label,
  group,
  state,
  why: null,
  url: null,
  startedAt: null,
  finishedAt: null,
  attempt: null,
  ...more,
});

export const jobState = (j: Pick<TrackJob, "status" | "conclusion">) => stateOf(j);

export const fromJob = (j: TrackJob): Partial<Step> => ({
  url: j.url,
  startedAt: j.startedAt,
  finishedAt: j.finishedAt,
  attempt: j.attempt,
  ...(jobState(j) === "waiting" ? { why: "Waiting for the owner's approval on GitHub." } : {}),
});
