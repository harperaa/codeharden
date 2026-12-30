import { isDeepStrictEqual } from "node:util";
import {
  type FactoryLimits,
  FactoryTuning,
  FactoryLimits as Limits,
  type Project,
  type TutorialLimits,
} from "@codeden/contracts";
import { DAILY_BUDGET_USD, DAILY_TOKENS, LIMITS, PER_WORK } from "./app";

/**
 * The offer's settings and a person's own. What a person has set for the project, also before it
 * was a factory, is theirs: it is asked about when it differs from the offer, and nothing of it is
 * ever loosened unasked.
 */

type Has = Pick<Project, "factoryLimits">;

const UNTOUCHED = { limits: Limits.parse({}), tuning: FactoryTuning.parse({}) };

/** What the guide says of a project's limits. */
export const limitsOf = ({ factoryLimits: l }: Has): TutorialLimits => ({
  usd: l.dailyBudget.usd ?? null,
  tokens: l.dailyBudget.tokens ?? null,
  autoMerge: l.autoMerge,
});

/** Whether a factory works as the offer said, as far as the offer said anything about it. */
export const isAsOffered = (project: Has): boolean => {
  const { usd, tokens, autoMerge } = limitsOf(project);
  return usd === DAILY_BUDGET_USD && tokens === DAILY_TOKENS && autoMerge;
};

/** Whether someone has set any of the project's limits: then all of them are theirs. */
export const hasOwnLimits = ({ factoryLimits }: Has): boolean =>
  !isDeepStrictEqual(Limits.parse(factoryLimits), UNTOUCHED.limits);

/** Whether nobody has changed how the project's pipeline works. */
export const isTuningUntouched = (tuning: FactoryTuning | undefined): boolean =>
  !tuning || isDeepStrictEqual(FactoryTuning.parse(tuning), UNTOUCHED.tuning);

const isUnset = ({ usd, tokens }: FactoryLimits["dailyBudget"]) =>
  usd === undefined && tokens === undefined;

/** Theirs as they are. Only a daily budget is added where there is none: a factory needs one. */
export const keptLimits = (own: FactoryLimits): FactoryLimits =>
  isUnset(own.dailyBudget) ? { ...own, dailyBudget: LIMITS.dailyBudget } : own;

/** What the question named, the budget and who merges, as offered. The rest stays theirs. */
export const offeredLimits = (own: FactoryLimits): FactoryLimits => ({
  ...own,
  dailyBudget: LIMITS.dailyBudget,
  autoMerge: LIMITS.autoMerge,
  itemBudget: isUnset(own.itemBudget) ? PER_WORK : own.itemBudget,
});
