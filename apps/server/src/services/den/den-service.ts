import {
  type DenProject,
  type DenSnapshot,
  type FactoryItem,
  type FactoryLoop,
  isActiveSession,
  isFactoryMode,
  type Project,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { budgetSpend, type FactoryContext } from "../factory/context";
import { localDay } from "../factory/policy";
import { factoryStats, viewWindow } from "../factory/stats";
import { scoutLenses, shownLoopState, shownSpend } from "../factory/status";
import { readTurns, sessionsOf } from "../factory/step-times-read";
import { readAsking, readHeld, readItems, readRequests, readStatuses, readStays } from "./read";
import { denItem, isWaiting, mayShow, type Work, workOf } from "./work";

export interface DenServiceDeps {
  db: Db;
  /** The factory's own state and rules: what the Den says always follows the Factory view. */
  factory: FactoryContext;
}

/** A factory project with its loop and the work of it the Den may show. */
interface Factory {
  project: Project;
  loop: FactoryLoop;
  items: FactoryItem[];
}

/**
 * `GET /api/den` (§13): every active factory project's work today, for the view around the
 * orchestrator's chat. Read on every factory event while a Den is open, so it is one pass over the
 * database: a few queries per project, then a few for all of their work together, and no call to
 * GitHub or the runner. What it says about a project and its work comes from the functions the
 * Factory view's status is made with (`status.ts`, `factoryNeed`), never from rules of its own.
 */
export class DenService {
  constructor(private readonly deps: DenServiceDeps) {}

  snapshot(): DenSnapshot {
    const { db, factory: ctx } = this.deps;
    const now = ctx.now();
    const { mergedSince: dayStart, failedSince } = viewWindow(now);
    const globalKill = ctx.settings.get().factory.killSwitch;
    const factories = ctx.projects
      .list()
      .filter((project) => isFactoryMode(project.autonomyMode))
      .map((project) => ({
        project,
        loop: ctx.store.loopOrNew(project.id, now),
        items: readItems(db, project.id, { dayStart, failedSince }),
      }));
    const work = this.shownWork(factories, now, dayStart);

    const stays = readStays(
      db,
      work.map((w) => w.item.id),
      dayStart,
    );
    const turns = readTurns(
      db,
      work.flatMap((w) => sessionsOf(w.item)),
      dayStart,
      now.getTime(),
    );
    const requests = new Map(
      factories.map(({ project: { id } }) => {
        const issues = work.flatMap((w) =>
          w.item.projectId === id && w.item.issue ? [w.item.issue.number] : [],
        );
        return [id, readRequests(db, id, issues)];
      }),
    );
    const projects = factories.map((f) => denProject(ctx, f, globalKill));
    const isToldToStop = projects.length > 0 && projects.every((p) => p.killSwitch);
    return {
      now: now.toISOString(),
      dayStart,
      stopped: (globalKill || isToldToStop) && projects.every((p) => p.stillRunning.length === 0),
      draining: !globalKill && factories.some((f) => isDraining(f)),
      projects,
      items: work.map((w) =>
        denItem(w, {
          askedFor: w.item.issue
            ? (requests.get(w.item.projectId)?.get(w.item.issue.number) ?? null)
            : null,
          stays: stays.get(w.item.id) ?? [],
          turns: sessionsOf(w.item).flatMap((id) => turns.get(id) ?? []),
          today: { start: Date.parse(dayStart), end: now.getTime() },
        }),
      ),
      mergedToday: factories.reduce((n, f) => n + factoryStats(f.items, now).mergedToday, 0),
    };
  }

  /** The work to show of every project, oldest first within each. */
  private shownWork(factories: readonly Factory[], now: Date, dayStart: string): Work[] {
    const { db, factory: ctx } = this.deps;
    const work = factories.flatMap(({ project, items }) => {
      const queued = items.filter(isWaiting).flatMap((i) => i.issue?.number ?? []);
      const held = readHeld(db, project.id, queued);
      return workOf(ctx, project, items, held);
    });
    const sessionIds = work.flatMap((w) => w.shown.activeSessionId ?? []);
    const statuses = readStatuses(db, sessionIds);
    const asking = readAsking(db, sessionIds);
    return work
      .map((w) => {
        const id = w.shown.activeSessionId ?? "";
        return { ...w, session: statuses.get(id) ?? null, asking: asking.has(id) };
      })
      .filter((w) => mayShow(w, now, dayStart));
  }
}

/** Finishing its work and then stopping, also while that waits for a tick to begin. */
const isDraining = ({ project, loop }: Pick<Factory, "project" | "loop">): boolean =>
  !project.killSwitch && (loop.drain !== null || loop.drainAsked !== null);

function denProject(
  ctx: FactoryContext,
  { project, loop, items }: Factory,
  globalKill: boolean,
): DenProject {
  const limits = project.factoryLimits;
  const spend = budgetSpend(ctx, project.id, localDay(ctx.now()), limits, loop.budgetReset);
  return {
    id: project.id,
    name: project.name,
    mode: project.autonomyMode,
    loopState: shownLoopState(project, loop, globalKill),
    killSwitch: project.killSwitch,
    stoppedInDen:
      loop.stoppedInDen !== null && (project.killSwitch || isDraining({ project, loop })),
    drained: project.killSwitch && loop.drainedAt !== null,
    stillRunning: project.killSwitch || globalKill ? loop.stillRunning : [],
    pausedReason: loop.pausedReason,
    scout: project.autonomyMode === "dark_factory" ? scoutLooking(ctx, loop) : null,
    mergedToday: factoryStats(items, ctx.now()).mergedToday,
    spendToday: shownSpend(spend),
    dailyBudget: limits.dailyBudget,
  };
}

/**
 * The scout while it is really looking: one of its sessions is at work, with the areas its area
 * reviewers are on. Null between rounds, and while a round only waits (for a free agent, or at the
 * work-in-progress limit).
 */
function scoutLooking(ctx: FactoryContext, loop: FactoryLoop): DenProject["scout"] {
  const { round, sessionId } = loop.scout;
  if (!round) return null;
  const looking = { phase: round.phase, findings: round.findings.length };
  if (round.phase === "reviewing") {
    const areas = scoutLenses(ctx, loop).flatMap((l) => (l.active && !l.reported ? [l.area] : []));
    return areas.length > 0 ? { ...looking, areas } : null;
  }
  const scout = sessionId ? ctx.repo.find(sessionId)?.session : undefined;
  return scout && isActiveSession(scout) ? { ...looking, areas: [] } : null;
}
