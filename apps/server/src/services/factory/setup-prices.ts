import type { ModelInfo, ModelPrice, Project } from "@codeden/contracts";
import { findPrice } from "../usage/prices";
import type { FactoryContext } from "./context";
import { workersOf } from "./who-works";

/**
 * Whose work a budget in dollars may not see (§12.6): a turn whose model has no price here, and
 * whose provider reports no cost, counts as $0. The card that turns a factory on (`setup-mode.ts`)
 * says so before anyone relies on that budget.
 */

/** The model id that stands for "the provider's default model". */
const DEFAULT_MODEL_ID = "default";

/** Whether CodeDen can price what this provider runs, going by its models and the price table. */
function isPriced(
  provider: string,
  wanted: string | null,
  models: readonly ModelInfo[],
  overrides: ModelPrice[],
): boolean {
  const entry = wanted
    ? models.find((m) => m.id === wanted || m.resolvedId === wanted)
    : (models.find((m) => m.isDefault) ?? models[0]);
  const ids = [entry?.resolvedId, entry?.id, wanted].filter((id) => typeof id === "string");
  if (ids.some((id) => findPrice(provider, id, overrides))) return true;
  // A default whose model isn't known yet is one of the provider's, so it goes by those.
  const isNamed = ids.some((id) => id !== DEFAULT_MODEL_ID);
  return !isNamed && models.some((m) => findPrice(provider, m.id, overrides) !== null);
}

/** The names of the providers the factory would work on now that have no price for their model. */
export function unpricedProviders(
  ctx: FactoryContext,
  project: Project,
  isDark: boolean,
  overrides: ModelPrice[],
): string[] {
  const { sessions } = ctx;
  const { builds, reviewer, scout } = workersOf(ctx, project);
  const agents = [...builds, ...(reviewer ? [reviewer] : []), ...(isDark ? [scout] : [])];
  // One the runner hasn't listed has no models to go by.
  const unpriced = agents.filter(({ provider, model }) => {
    const models = sessions.models(provider);
    return models.length > 0 && !isPriced(provider, model, models, overrides);
  });
  return [...new Set(unpriced.map(({ provider }) => sessions.displayName(provider)))];
}
