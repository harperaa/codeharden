import type { AgentJob, JobChoices } from "@/components/settings/agent-defaults";

/**
 * The jobs the "Use …, our suggestion" link sets, in first-run setup, in Settings and beside the
 * tutorial: all of these but the reviewer, which stays as it is. "All of these" is a person's own
 * choice of one agent for everything and still sets every job.
 */
export const hardenSuggestedJobs = (jobs: readonly AgentJob[]): AgentJob[] =>
  jobs.filter((job) => job !== "reviewer");

/**
 * What first-run setup preselects (docs/harden/UPSTREAM-DEVIATIONS.md, row 35). Upstream suggests
 * one agent for every job, the reviewer included. CodeHarden leaves the reviewer as it is saved,
 * which is Automatic on a new install: another provider than the builder's when one is available.
 * A person can still pick a reviewer there.
 */
export function hardenSetupSuggestion(suggested: Partial<JobChoices>): Partial<JobChoices> {
  const { reviewer: _, ...others } = suggested;
  return others;
}

/**
 * What the page says about that suggestion; `name` is the suggested agent and model. The sentence
 * about Automatic is there only while the reviewer is on it.
 */
export function hardenSetupIntro(name: string, { provider }: JobChoices["reviewer"]): string {
  const reviews =
    provider === "auto" ? " Reviews stay on Automatic: another agent when one is available." : "";
  return `We suggest ${name} for every job except reviews, since you have it set up.${reviews} Change what you like, now or later in Settings.`;
}
