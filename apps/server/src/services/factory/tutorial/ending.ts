import { existsSync } from "node:fs";
import { isFactoryMode, type Tutorial, type TutorialMoment } from "@codeden/contracts";
import { ServiceError } from "../../errors";
import type { FactoryPreviews } from "../../preview/preview";
import type { ProjectService } from "../../projects/project-service";
import type { UsageService } from "../../usage/usage-service";
import type { FactoryContext } from "../context";
import type { FactoryService } from "../factory-service";
import { localDay } from "../policy";
import { onGithub } from "./facts";

/** The end of the tutorial (§13): what it cost, and what becomes of its project. */
export interface EndingDeps {
  service: Pick<FactoryService, "setKillSwitch" | "setMode">;
  factory: FactoryContext;
  projects: Pick<ProjectService, "archive" | "list">;
  previews: Pick<FactoryPreviews, "act">;
  usage: Pick<UsageService, "spendSince" | "providerBilling" | "settingsResponse">;
}

/** Stopping a project's agents takes them a moment; it is removed once they are gone. */
const REMOVE_TRIES = 20;
const REMOVE_EVERY_MS = 250;

/** Everything the project's agents did since it began, and how they are paid for. */
export async function costOf(
  { usage, factory }: EndingDeps,
  projectId: string,
  since: string,
): Promise<NonNullable<Tutorial["cost"]>> {
  const { usd } = usage.spendSince(localDay(new Date(since)), projectId);
  const billing = await usage.providerBilling();
  const used = factory.store
    .items(projectId)
    .flatMap((i) => [i.builderProvider, i.reviewerProvider])
    .flatMap((provider) => (provider ? [billing[provider] ?? "unknown"] : []));
  if (used.includes("api")) return { usd, billing: "api" };
  const plan = used.length > 0 && used.every((b) => b === "subscription");
  return { usd, billing: plan ? "subscription" : "unknown" };
}

/** Stops the project's app. True when something of it still runs, which must not hold anyone up. */
async function stopApp({ previews }: EndingDeps, id: string): Promise<boolean> {
  const app = await previews.act(id, { action: "stop" }).catch(() => null);
  return app === null || app.error !== null;
}

/**
 * Out of CodeDen. Its folder and its repository are the person's and aren't touched. Says whether
 * something of its app still runs.
 */
export async function removeProject(deps: EndingDeps, id: string): Promise<boolean> {
  await deps.service.setKillSwitch(id, true);
  const appLeft = await stopApp(deps, id);
  for (let n = 1; ; n++) {
    try {
      deps.projects.archive(id);
      return appLeft;
    } catch (error) {
      const busy = error instanceof ServiceError && error.code === "project_has_active_sessions";
      if (!busy || n === REMOVE_TRIES) throw error;
      await new Promise((done) => setTimeout(done, REMOVE_EVERY_MS));
    }
  }
}

/**
 * What a try leaves behind when the person starts over: all of it stays theirs, and none of it
 * goes on, or costs anything, without them. Its agents are stopped, and it is no factory any
 * more: starting the next one again after a stop ("go" in the Den) must not wake this one too.
 */
export async function leaveBehind(
  deps: EndingDeps,
  t: Tutorial,
): Promise<Omit<Extract<TutorialMoment, { kind: "started_over" }>, "kind" | "at">> {
  const project = deps.projects.list().find((p) => p.id === t.projectId);
  if (!project) return { folder: null, repository: null, stopped: false, appLeft: false };
  const stopped = isFactoryMode(project.autonomyMode);
  if (stopped) {
    if (!project.killSwitch) await deps.service.setKillSwitch(project.id, true);
    await deps.service.setMode(project.id, { mode: "assisted" });
  }
  const appLeft = await stopApp(deps, project.id);
  return {
    folder: existsSync(project.path) ? project.path : null,
    repository: onGithub(project)?.repository ?? null,
    stopped,
    appLeft,
  };
}
