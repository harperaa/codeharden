import type { FactoryTuning } from "@codeden/contracts";
import type { RateLimitReading } from "../../services/factory/availability";
import {
  pickReviewer,
  type ReviewerChoice,
  type ReviewerWait,
} from "../../services/factory/reviewer-choice";
import type { FactorySessions } from "../../services/factory/sessions";
import { limitedOnOtherModels } from "./reviewer-wait";

/** What a pick reads: the factory's view of its providers, and their usage windows. */
export interface ReviewerPickDeps {
  sessions: Pick<
    FactorySessions,
    "providers" | "unavailable" | "displayName" | "refreshAvailability" | "runnable"
  >;
  tuning: FactoryTuning;
  windows: ReadonlyArray<RateLimitReading & { windowId: string }>;
  nowMs: number;
}

/**
 * The factory's `pickReviewer`, for a verification run. Three things differ, all of which left a
 * run waiting for good:
 *
 * - Providers are detected again when that is old. Only the factory's own loop did it, so where
 *   no loop runs (a pull request verified on request, a stopped factory) a provider that was
 *   signed out once stayed signed out.
 * - The builder's provider isn't skipped for a weekly limit of another of its models: the review
 *   on the builder's model can run.
 * - A `retry` (the run has waited a while) also counts a provider skipped after an earlier
 *   factory failure: this start says whether that still holds.
 *
 * A provider that isn't installed, is turned off, signed out, too old or at a limit of its own is
 * never tried.
 */
export function pickForVerification(
  deps: ReviewerPickDeps,
  author: { provider: string | null; model: string | null },
  retry: boolean,
): ReviewerChoice | ReviewerWait {
  const { sessions, tuning, windows, nowMs } = deps;
  sessions.refreshAvailability();
  const input = {
    author,
    tuning,
    available: sessions.providers(),
    unavailable: sessions.unavailable(),
    name: (id: string) => sessions.displayName(id),
  };
  const choice = pickReviewer(input);
  if (!choice.wait) return choice;
  const usable = input.unavailable
    .map((u) => u.provider)
    .filter(
      (id) =>
        (id === author.provider && limitedOnOtherModels(windows, id, author.model, nowMs)) ||
        (retry && sessions.runnable(id, { ignoreFailures: true }).runnable),
    );
  if (usable.length === 0) return choice;
  return pickReviewer({
    ...input,
    available: [...input.available, ...usable],
    unavailable: input.unavailable.filter((u) => !usable.includes(u.provider)),
  });
}
