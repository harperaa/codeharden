import { FactoryTuning, type Project, withoutBidi } from "@codeden/contracts";
import { projectDefaultProvider } from "../projects/project-config";
import { autoOrder } from "../sessions/provider-order";
import {
  type AgentChoice,
  type AgentWait,
  type AgentWanted,
  builderFor,
  chooseAgent,
  scoutAgent,
  withAgentDefaults,
} from "./agent-choice";
import type { FactoryContext } from "./context";
import { pickReviewer } from "./reviewer-choice";

/**
 * Who would do a factory's work if it started now (§10.1): said to the person before they turn a
 * factory on, and what its budget is checked against.
 */

export interface Worker {
  provider: string;
  /** Null: the provider's default model. */
  model: string | null;
}

export interface Workers {
  /** Builders, the docs builder last when it is another one. */
  builds: Worker[];
  /** Null while no provider can review. */
  reviewer: Worker | null;
  scout: Worker;
}

/** `project`: null for one that doesn't exist yet, which starts with the app's defaults. */
export function workersOf(ctx: FactoryContext, project: Project | null): Workers {
  const { sessions } = ctx;
  const role = ctx.settings.get().providers.agent;
  const saved = project ? ctx.store.loopOrNew(project.id).tuning : FactoryTuning.parse({});
  const tuning = withAgentDefaults(ctx, project?.id, saved);
  const available = sessions.providers(project?.id);
  /** Where a session starts, and on which model, by the same rules as `SessionService`. */
  const settle = (wanted: AgentWanted, choice: AgentChoice | AgentWait | null): Worker => {
    const agent = !choice || "waiting" in choice ? wanted : choice;
    const usual = [project && projectDefaultProvider(project), role.provider];
    const provider =
      agent.provider !== "auto"
        ? agent.provider
        : (usual.find((id) => id && available.includes(id)) ?? autoOrder(available)[0] ?? "auto");
    // A model nobody chose for this job is the project's or the coding agents'.
    if (agent.model || agent.own) return { provider, model: agent.model };
    const hasPreset = project?.defaultModel || project?.defaultEffort || project?.defaultSpeed;
    if (hasPreset && provider === project.defaultProvider)
      return { provider, model: project.defaultModel };
    return { provider, model: provider === role.provider ? role.model : null };
  };
  const [features, docs] = (["feature", "docs"] as const).map((type) => {
    const wanted = builderFor(ctx, project, { type }, tuning);
    return settle(wanted, project && chooseAgent(ctx, project, wanted, "build"));
  }) as [Worker, Worker];
  const isSame = docs.provider === features.provider && docs.model === features.model;
  const builds = isSame ? [features] : [features, docs];
  const scout = (): Worker => {
    const { scoutProvider: provider, scoutModel: model } = tuning;
    const { wanted, choice } = project
      ? scoutAgent(ctx, project, tuning)
      : { wanted: { provider, model, own: provider !== "auto" }, choice: null };
    return settle(wanted, choice);
  };
  const author = features;
  const unavailable = sessions.unavailable(project?.id);
  const reviewer = pickReviewer({ author, tuning, available, unavailable });
  return {
    builds,
    reviewer: reviewer.wait ? null : { provider: reviewer.provider, model: reviewer.model },
    scout: scout(),
  };
}

/** "Claude Code", or "Claude Code (Opus 5.6)" where a model was chosen; null for nobody yet. */
export function workerName(ctx: FactoryContext, worker: Worker | null | undefined): string | null {
  if (!worker || worker.provider === "auto") return null;
  const name = ctx.sessions.displayName(worker.provider);
  const { model } = worker;
  if (!model) return name;
  const known = ctx.sessions
    .models(worker.provider)
    .find((m) => m.id === model || m.resolvedId === model);
  // Its label is the provider's word, or the person's own for a model they added.
  const label = withoutBidi(known?.label ?? model)
    .replace(/\s+/g, " ")
    .slice(0, 40);
  return `${name} (${label})`;
}
