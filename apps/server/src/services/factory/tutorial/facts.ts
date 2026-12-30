import {
  type FactoryItem,
  isActiveSession,
  isBudgetPause,
  isFactoryMode,
  isLocalWorkUrl,
  type Project,
  type Tutorial,
} from "@codeden/contracts";
import type { FactoryPreviews } from "../../preview/preview";
import { scoutAgent } from "../agent-choice";
import type { FactoryContext } from "../context";
import { awaitedProvider, providerText } from "../provider-wait";
import { recoverable } from "../recover";
import { startsTheApp } from "./app";
import type { AppFacts, ChangeFacts, Facts, FiledIssue, ProjectFacts, ScoutFacts } from "./machine";
import { hasOwnLimits, keptLimits, limitsOf } from "./settings";

/**
 * What is true about the tutorial's project right now (§13), read from the factory's own state and
 * the app preview. Nothing here changes anything, and nothing is worked out from similar text: the
 * person's change is the item of the issue that was filed for it.
 */

export interface FactsDeps {
  /** The factory's own state (`FactoryService.ctx`). */
  factory: FactoryContext;
  previews: Pick<FactoryPreviews, "status">;
}

export function readFacts(
  deps: FactsDeps,
  projectId: string,
  known: {
    issue: FiledIssue | null;
    /** The factory's own id for the work on it. */
    item: string | null;
    darkSince: string | null;
    stopSince: string | null;
  },
): Omit<Facts, "missing" | "project"> & { project: ProjectFacts } {
  const project = projectFacts(deps, projectId, known.stopSince);
  return {
    project,
    app: project.archived ? null : appFacts(deps, projectId),
    change: known.issue === null ? null : changeFacts(deps, projectId, known.issue, known.item),
    scout: known.darkSince === null ? null : scoutFacts(deps, projectId, known.darkSince),
  };
}

function projectFacts(
  { factory }: FactsDeps,
  projectId: string,
  stopSince: string | null,
): ProjectFacts {
  const project = factory.projects.get(projectId);
  const loop = factory.store.loop(projectId);
  const reason = loop?.state === "paused" ? loop.pausedReason : null;
  return {
    archived: project.archivedAt !== null,
    factory: isFactoryMode(project.autonomyMode),
    dark: project.autonomyMode === "dark_factory",
    stopped: factory.settings.get().factory.killSwitch
      ? "everywhere"
      : project.killSwitch
        ? loop?.stoppedInDen
          ? "in_den"
          : "elsewhere"
        : null,
    paused: reason ? { reason, budget: isBudgetPause(reason) } : null,
    repository: onGithub(project),
    // Theirs count before it is a factory too: that is what they are asked about.
    limits:
      isFactoryMode(project.autonomyMode) || hasOwnLimits(project)
        ? limitsOf({ factoryLimits: keptLimits(project.factoryLimits) })
        : null,
    others: {
      running: others(factory, projectId)
        .filter((p) => !p.killSwitch)
        .map((p) => p.name),
      stopped: stoppedAlong(factory, projectId, stopSince).map((p) => p.name),
    },
  };
}

/** The person's own factories. */
const others = (factory: FactoryContext, projectId: string): Project[] =>
  factory.projects.list().filter((p) => p.id !== projectId && isFactoryMode(p.autonomyMode));

/** The ones that the Den's stop stopped since stopping was the lesson, none from before it. */
export function stoppedAlong(
  factory: FactoryContext,
  projectId: string,
  stopSince: string | null,
): Project[] {
  if (stopSince === null) return [];
  return others(factory, projectId).filter((p) => {
    const at = factory.store.loop(p.id)?.stoppedInDen;
    return at ? at >= stopSince : false;
  });
}

/** The project's repository on GitHub, however it got there; null while it has none. */
export function onGithub(project: Project): Tutorial["connected"] {
  if (project.kind !== "github") return null;
  const repository = `${project.github.owner}/${project.github.repo}`;
  return { repository, url: `https://github.com/${repository}` };
}

function appFacts({ previews }: FactsDeps, projectId: string): AppFacts {
  const { phase, url, sha, error, plan } = previews.status(projectId);
  const strange = phase === "ready" && plan !== null && !startsTheApp(plan);
  return {
    running: phase === "running" && url !== null,
    url,
    sha,
    // While it runs, an error is only a look for a newer one that failed and is tried again.
    lag: phase === "running" ? error : null,
    error: strange
      ? `What starts the app changed (${plan.command}), so it waits for you to look at it.`
      : phase === "failed" || phase === "ready"
        ? error
        : null,
  };
}

const STAGES: Record<FactoryItem["stage"], ChangeFacts["stage"]> = {
  candidate: "waiting",
  ignored: "waiting",
  backlog: "waiting",
  building: "building",
  verifying: "checking",
  watching: "merged",
  merged: "merged",
  // A person merges what touches a protected area.
  escalated: "stopped",
  failed: "stopped",
  rejected: "dropped",
  reverted: "dropped",
};

/** Notes that say no agent can start: none available, the one wanted isn't, or its start failed. */
const NO_AGENT = /^(Waiting: (no |.+ is )|Waiting for \w+ capacity|Build not started)/;

function changeFacts(
  { factory }: FactsDeps,
  projectId: string,
  issue: FiledIssue,
  takenOnAs: string | null,
): ChangeFacts | null {
  // A number of an issue kept here can be another one on GitHub, once the project has moved there.
  const isIt = ({ number, url }: FiledIssue) =>
    isLocalWorkUrl(issue.url) ? url === issue.url : number === issue.number;
  const item =
    factory.store
      .items(projectId)
      .filter((i) => i.source === "issue" && i.issue && isIt(i.issue))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ??
    // It moved with the project, and goes on there as the same work.
    (takenOnAs ? factory.store.item(takenOnAs) : undefined);
  if (!item) return null;
  // The loop puts it back by itself, so it hasn't stopped.
  const recovers = item.stage === "failed" && recoverable(item);
  // Though not before its own agent can work again.
  const awaited = recovers
    ? awaitedProvider(factory, item, factory.sessions.providers(projectId))
    : undefined;
  const note = item.note && NO_AGENT.test(item.note) ? item.note : null;
  const stage = recovers ? (item.pr ? "checking" : "building") : STAGES[item.stage];
  return {
    item: item.id,
    stage,
    planned: item.type !== "feature" && item.type !== "bug" ? true : item.investigation !== null,
    reviewed: item.reviewerSessionId !== null || item.review !== null,
    rounds: item.attempts,
    pr: item.pr,
    mergedAt: item.mergedAt,
    mergeSha: item.mergeSha,
    // Found out by the service, where the app runs another commit.
    live: false,
    reason: item.reason,
    waiting:
      awaited === undefined ? note : `Waiting for ${providerText(factory, awaited, projectId)}`,
    retrying: recovers && awaited === undefined ? item.reason : null,
  };
}

function scoutFacts({ factory }: FactsDeps, projectId: string, since: string): ScoutFacts {
  const { scout, tuning } = factory.store.loopOrNew(projectId, factory.now());
  const session = scout.sessionId ? factory.repo.find(scout.sessionId)?.session : undefined;
  const first = factory.store
    .items(projectId)
    .filter((i) => i.source === "discovery" && i.issue && i.createdAt >= since)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const agent = scoutAgent(factory, factory.projects.get(projectId), tuning).choice;
  return {
    looking: scout.round !== null && session !== undefined && isActiveSession(session),
    over: scout.round === null && scout.lastRoundAt !== null && scout.lastRoundAt >= since,
    note: scout.lastRoundNote,
    found: first?.issue
      ? { title: first.title, number: first.issue.number, url: first.issue.url }
      : null,
    waiting: scout.round === null && "waiting" in agent ? agent.waiting : null,
    off: scout.round === null && !tuning.minBacklog,
  };
}
