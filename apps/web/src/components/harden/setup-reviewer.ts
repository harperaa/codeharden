import type { JobChoices } from "@/components/settings/agent-defaults";

/**
 * What first-run setup preselects (docs/harden/UPSTREAM-DEVIATIONS.md, row 34). Upstream suggests
 * one agent for every job, the reviewer included. CodeHarden leaves the reviewer as it is saved,
 * which is Automatic on a new install: another provider than the builder's when one is available.
 * A person can still pick a reviewer there.
 */
export function hardenSetupSuggestion(suggested: Partial<JobChoices>): Partial<JobChoices> {
  const { reviewer: _, ...others } = suggested;
  return others;
}

/** What the page says about that suggestion; `name` is the suggested agent and model. */
export const hardenSetupIntro = (name: string): string =>
  `We suggest ${name} for every job except reviews, since you have it set up. Reviews stay on Automatic: another agent when one is available. Change what you like, now or later in Settings.`;
