import {
  type DenItem,
  DenSnapshot,
  type DenStay,
  type FactoryStatus,
  type FactoryWorkItem,
  factoryNeed,
  factoryNeedLabel,
  isFactoryMode,
  type PipelineStep,
} from "@codeden/contracts";
import type { CodeDenClient } from "../client";
import type { FactoryApi } from "../factory-api";
import type { MockWorld } from "./world";

const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** The way each kind of work takes to where it is, for a plausible day behind it. */
const WAY: PipelineStep[] = ["queued", "analyze", "implement", "review", "merge"];

/** The item's day: an even walk to the step it is in, since the fixture only knows the last one. */
function trailOf(w: FactoryWorkItem, dayStart: number, now: number): DenStay[] {
  const since = Date.parse(w.stepSince ?? w.updatedAt);
  const over = w.finishedAt !== null;
  const reached = over ? WAY.length : Math.max(0, WAY.indexOf(w.step));
  const steps = WAY.slice(0, reached).map((step) =>
    step === "analyze" && w.type === "bug" ? "reproduce" : step,
  );
  const each = 14 * MINUTE;
  const past = steps.map((step, i) => ({
    step,
    from: since - (steps.length - i) * each,
    to: since - (steps.length - i - 1) * each,
    worked: step !== "queued" && step !== "merge",
  }));
  const stays: { step: PipelineStep; from: number; to: number | null; worked: boolean }[] = over
    ? past
    : [...past, { step: w.step, from: since, to: null, worked: w.activeSessionId !== null }];
  return stays
    .filter((s) => (s.to ?? now) > dayStart)
    .map((s) => ({
      ...s,
      from: iso(Math.max(s.from, dayStart)),
      to: s.to === null ? null : iso(s.to),
    }));
}

/**
 * `/api/den` over the mock world: every factory project's status, combined as the server does, and
 * the Den's stop and start of all of them.
 */
export function mockDenApi(
  world: MockWorld,
  factory: FactoryApi,
): Pick<CodeDenClient, "getDen" | "newDenProject" | "stopDen" | "resumeDen"> {
  /** The projects the Den's stop stopped (`FactoryLoop.stoppedInDen`). */
  const stoppedHere = new Set<string>();
  const factoryProjects = () =>
    world.snapshot.projects.filter((p) => isFactoryMode(p.autonomyMode));
  const withStatus = () =>
    Promise.all(
      factoryProjects().map(async ({ id, name }) => ({ id, name, ...(await factory.status(id)) })),
    );
  const isHeld = (p: FactoryStatus) => p.killSwitch || p.drain !== null;

  const itemOf = (
    projectId: string,
    f: FactoryStatus,
    w: FactoryWorkItem,
    dayStart: number,
    now: number,
  ): DenItem => {
    const session = w.activeSessionId ? world.session(w.activeSessionId) : undefined;
    const over = w.finishedAt !== null;
    const kind = factoryNeed(w, {
      now,
      ownsOpenPr: w.ownedPr !== null,
      recovering: w.recovering,
      prWaitsForYou: f.pullRequests.some((p) => p.itemId === w.id && p.state === "waiting_for_you"),
      agentWaiting: session?.status === "waiting",
      specPending: w.specApproval === "pending",
    });
    const label =
      kind && factoryNeedLabel(kind, { attempts: w.attempts, prNumber: w.ownedPr?.number ?? null });
    return {
      id: w.id,
      projectId,
      title: w.title,
      type: w.type,
      stage: w.stage,
      step: w.step,
      source: w.source,
      issue: w.issue,
      pr: w.pr,
      askedFor: null,
      attempts: w.attempts,
      activeSessionId: over ? null : w.activeSessionId,
      working: !over && (session?.status === "running" || session?.status === "starting"),
      need: kind && label ? { kind, label } : null,
      reason: w.reason,
      createdAt: iso(Date.parse(w.stepSince ?? w.updatedAt) - 90 * MINUTE),
      finishedAt: w.finishedAt,
      trail: trailOf(w, dayStart, now),
      ...world.denItems.get(w.id),
    };
  };

  return {
    async newDenProject() {
      throw new Error("The mock server makes no projects.");
    },
    async getDen() {
      const now = Date.now();
      const dayStart = new Date(now).setHours(0, 0, 0, 0);
      const projects = factoryProjects();
      const statuses = await Promise.all(projects.map((p) => factory.status(p.id)));
      const factories = projects.flatMap((project, i) => {
        const f = statuses[i];
        return f ? [{ project, f }] : [];
      });
      const globalKill = world.snapshot.settings.factory.killSwitch;
      return DenSnapshot.parse({
        now: iso(now),
        dayStart: iso(dayStart),
        stopped: globalKill || (factories.length > 0 && factories.every(({ f }) => f.killSwitch)),
        draining: factories.some(({ f }) => f.drain !== null),
        projects: factories.map(({ project, f }) => ({
          id: project.id,
          name: project.name,
          mode: f.mode,
          loopState: f.loopState,
          killSwitch: f.killSwitch,
          stoppedInDen: stoppedHere.has(project.id) && isHeld(f),
          drained: false,
          mergedToday: f.mergesToday,
          stillRunning: [],
          pausedReason: f.pausedReason,
          scout:
            f.scout && f.scout.phase !== "idle" && !f.killSwitch && !f.drain
              ? {
                  phase: f.scout.phase,
                  areas: f.scout.lenses.filter((l) => l.active).map((l) => l.area),
                  findings: f.scout.findings,
                }
              : null,
          spendToday: { tokens: f.spendToday.tokens, usd: f.spendToday.usd },
          dailyBudget: f.limits.dailyBudget,
        })),
        items: factories.flatMap(({ project, f }) => {
          const seen = new Set<string>();
          return [...f.backlog, ...f.inProgress, ...f.viewRecent, ...f.recent]
            .filter((w) => !seen.has(w.id) && seen.add(w.id))
            .map((w) => itemOf(project.id, f, w, dayStart, now));
        }),
        mergedToday: factories.reduce((n, { f }) => n + f.mergesToday, 0),
      });
    },
    async stopDen(mode, only) {
      const projects = (await withStatus()).filter((p) => !only || p.id === only);
      for (const p of projects) if (!isHeld(p)) stoppedHere.add(p.id);
      const answers = await Promise.all(
        projects.map((p) => factory.killSwitch({ projectId: p.id }, true, { mode })),
      );
      return {
        halted: answers.reduce((n, a) => n + a.stoppedSessions.length, 0),
        draining: answers.some((a) => a.draining),
        inFlight: answers.reduce((n, a) => n + a.inFlight, 0),
        failed: [],
        stillRunning: [],
      };
    },
    async resumeDen(only) {
      // A stop from anywhere else stands, the global switch included.
      const { killSwitch: globalStop } = world.snapshot.settings.factory;
      const projects = (await withStatus()).filter((p) => !only || p.id === only);
      const mine = projects.filter((p) => isHeld(p) && stoppedHere.has(p.id));
      for (const p of mine) await factory.killSwitch({ projectId: p.id }, false);
      for (const p of projects) stoppedHere.delete(p.id);
      const awake = globalStop ? [] : mine;
      const stayed = projects.filter((p) => globalStop || (isHeld(p) && !mine.includes(p)));
      return {
        running: awake.filter((p) => !p.pausedReason).map((p) => p.name),
        paused: awake.flatMap(({ id, name, pausedReason: reason }) =>
          reason ? [{ id, name, reason }] : [],
        ),
        stayed: stayed.map(({ id, name }) => ({ id, name })),
        failed: [],
      };
    },
  };
}
