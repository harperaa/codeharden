import { randomUUID } from "node:crypto";
import {
  DRAIN_PER_PROJECT,
  DRAIN_UNAVAILABLE,
  isFactoryMode,
  type KillSwitchMode,
  type KillSwitchResponse,
  type Project,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { SettingsStore } from "../../settings-store";
import { badRequest, conflict } from "../errors";
import type { InboxService } from "../inbox-service";
import { type FactoryContext, isStopped } from "./context";
import { haltProject, releasedLoop, stopWork } from "./controls";
import { advanceDrain, drainInboxId, drainStatus, startDrain } from "./drain";

export interface KillSwitchesDeps {
  ctx: FactoryContext;
  events: EventStore;
  settings: SettingsStore;
  inbox: InboxService;
  /** Runs after the ticks and other changes already queued for the project. */
  serialize<T>(projectId: string, what: string, run: () => Promise<T> | T): Promise<T>;
  /** Whether a tick or another change of the project is under way. */
  isBusy(projectId: string): boolean;
  /** Schedules a tick. */
  soon(projectId: string): void;
}

export interface StopOptions {
  mode?: KillSwitchMode;
  drainLimitMin?: number | null;
  /** The Den's stop, which is remembered for as long as it holds (`FactoryLoop.stoppedInDen`). */
  inDen?: boolean;
}

/**
 * The kill switches (§10.1): stopping a factory at once, letting it finish first (a drain,
 * `drain.ts`), and starting it again. A stop of either kind is written down at once
 * (`FactoryStore.noteSwitch`), so a restart never forgets it. But the loop is changed by one writer
 * at a time, so a drain and a start can wait behind a tick, and stopping the agents takes a
 * moment. Whatever arrives meanwhile, from whichever screen, the last word wins: a start looks
 * whether a stop was said since before each of its steps, and a drain whether it is still asked for.
 */
export class KillSwitches {
  /** By project, how many stops were said. */
  private readonly stops = new Map<string, number>();
  /** By project, the last start that waits. */
  private readonly starting = new Map<string, { stands(): boolean }>();
  /** The drains that wait for their turn here; one asked for before a restart isn't among them. */
  private readonly queued = new Set<string>();
  /** By project, the stops whose agents are still being stopped. */
  private readonly halting = new Map<string, Set<Promise<unknown>>>();

  constructor(private readonly deps: KillSwitchesDeps) {}

  /** Whether the project stopped by its own switch or is about to, as things were last said. */
  toldToStop(projectId: string): boolean {
    if (this.starting.get(projectId)?.stands()) return false;
    const loop = this.data.loop(projectId);
    return this.project(projectId).killSwitch || Boolean(loop?.drain ?? loop?.drainAsked);
  }

  async stop(projectId: string, opts: StopOptions = {}): Promise<KillSwitchResponse> {
    const isDrain = opts.mode === "drain";
    if (isDrain) this.assertCanDrain(projectId);
    const at = this.deps.ctx.now().toISOString();
    // Any stop from elsewhere makes it that one's; the Den's never takes over one that holds.
    if (!opts.inDen) this.data.noteSwitch(projectId, { stoppedInDen: null });
    else if (!this.toldToStop(projectId)) this.data.noteSwitch(projectId, { stoppedInDen: at });
    this.stops.set(projectId, (this.stops.get(projectId) ?? 0) + 1);
    if (isDrain) return this.drain(projectId, opts.drainLimitMin);
    this.data.noteSwitch(projectId, { drainAsked: null });
    this.write(projectId, true);
    return this.answer(projectId, await this.halt(projectId));
  }

  /** Releases the project's switch and calls off a drain. A pause stays (`releasedLoop`). */
  async release(projectId: string): Promise<KillSwitchResponse> {
    const stops = this.stops.get(projectId);
    const order = { stands: () => this.stops.get(projectId) === stops };
    this.starting.set(projectId, order);
    try {
      this.callOffDrain(projectId);
      // A stop still being carried out would take down what starts now.
      while (order.stands() && this.halting.has(projectId))
        await Promise.allSettled(this.halting.get(projectId) ?? []);
      if (order.stands()) {
        this.data.noteSwitch(projectId, { stoppedInDen: null });
        this.write(projectId, false);
      }
      await this.deps.serialize(projectId, "resume after kill", () => {
        if (order.stands()) this.start(projectId);
      });
    } finally {
      if (this.starting.get(projectId) === order) this.starting.delete(projectId);
    }
    return this.answer(projectId);
  }

  /**
   * What was said and hasn't happened yet, before a tick does anything else: agents that Stop now
   * couldn't stop are tried again, also when the factory runs again since (their sessions are closed,
   * so they do nothing useful, and their work waits for them), and a drain that waited when CodeDen
   * was closed begins.
   */
  async beforeTick(projectId: string): Promise<void> {
    const loop = this.data.loop(projectId);
    if (!loop) return;
    const stopped = isStopped(this.deps.ctx, projectId);
    if (loop.stillRunning.length > 0) {
      if (stopped) await this.carryOut(projectId, { again: true });
      else await stopWork(this.deps.ctx, projectId, { again: true });
    }
    if (!stopped && loop.drainAsked && !this.queued.has(loop.drainAsked.id))
      await this.beginDrain(projectId, loop.drainAsked.id);
  }

  /**
   * The global kill switch (`settings.factory.killSwitch`): stops every project's loop at once.
   * A drain is per project, so `mode: "drain"` is refused (400 `drain_per_project`). A project
   * whose drain it cuts short keeps its own switch on, so releasing the global switch leaves it
   * stopped, as its user asked. Releasing it when it isn't on changes nothing.
   */
  async setGlobal(on: boolean, mode: KillSwitchMode = "now"): Promise<KillSwitchResponse> {
    if (on && mode === "drain") {
      throw badRequest(
        "Finishing current work before stopping is per project; the global switch stops every factory now",
        DRAIN_PER_PROJECT,
      );
    }
    const stoppedSessions: string[] = [];
    const answer = { on, draining: false, inFlight: 0, stillRunning: [] as string[] };
    if (!on && !this.deps.settings.get().factory.killSwitch) return { ...answer, stoppedSessions };
    const settings = this.deps.settings.update({ factory: { killSwitch: on } });
    this.deps.events.append([{ type: "settings.updated", sessionId: null, payload: { settings } }]);
    const projects = this.deps.ctx.projects.list();
    if (!on) {
      for (const p of projects) if (!p.killSwitch && this.data.loop(p.id)) this.start(p.id);
      return { ...answer, stoppedSessions };
    }
    for (const { id } of projects) {
      if (this.toldToStop(id)) this.write(id, true);
      this.stops.set(id, (this.stops.get(id) ?? 0) + 1);
      this.data.noteSwitch(id, { stoppedInDen: null, drainAsked: null });
    }
    // All at once: nobody's agents work on while those of another project are stopped.
    const halts = await Promise.all(projects.map(({ id }) => this.halt(id)));
    for (const { id } of projects) answer.stillRunning.push(...this.stillRunning(id));
    return { ...answer, stoppedSessions: halts.flat() };
  }

  /** Agents at work although the project is stopped, because they couldn't be. */
  private stillRunning(projectId: string): string[] {
    if (!isStopped(this.deps.ctx, projectId)) return [];
    return this.data.loop(projectId)?.stillRunning ?? [];
  }

  /** Calls off a drain, one under way or one that still waits. The switch itself stays as it is. */
  callOff(projectId: string): void {
    this.callOffDrain(projectId);
    if (!this.project(projectId).killSwitch)
      this.data.noteSwitch(projectId, { stoppedInDen: null });
  }

  /** Write the project's kill switch (a `project.updated` event) when it changes. */
  write(projectId: string, on: boolean): void {
    const project = this.project(projectId);
    if (project.killSwitch === on) return;
    const next = { ...project, killSwitch: on, updatedAt: new Date().toISOString() } as Project;
    this.deps.events.append([
      { type: "project.updated", sessionId: null, payload: { project: next } },
    ]);
  }

  /**
   * Ask for a drain, or for another time limit of the one running. A kill switch that is on
   * already has nothing left to drain (it stays on).
   */
  private async drain(
    projectId: string,
    limitMin: number | null | undefined,
  ): Promise<KillSwitchResponse> {
    if (this.project(projectId).killSwitch) return this.answer(projectId);
    // A second one before the first has begun joins it, and only a limit it names is another.
    const limit =
      limitMin === undefined ? this.data.loop(projectId)?.drainAsked?.limitMin : limitMin;
    const id = randomUUID();
    this.data.noteSwitch(projectId, {
      drainAsked: { id, ...(limit === undefined ? {} : { limitMin: limit }) },
    });
    this.queued.add(id);
    try {
      const stopped = await this.deps.serialize(projectId, "drain", () =>
        this.beginDrain(projectId, id),
      );
      this.deps.soon(projectId);
      return this.answer(projectId, stopped);
    } finally {
      this.queued.delete(id);
    }
  }

  /**
   * Begins the drain that was asked for, if nothing said since took its place: a start that waits
   * between two drains would call off the second if the first began it. With nothing in flight it
   * is over at once.
   */
  private async beginDrain(projectId: string, id: string): Promise<string[]> {
    const { ctx } = this.deps;
    const asked = this.data.loop(projectId)?.drainAsked;
    if (asked?.id !== id) return [];
    const holds = () =>
      this.data.loop(projectId)?.drainAsked?.id === id &&
      !isStopped(ctx, projectId) &&
      isFactoryMode(this.project(projectId).autonomyMode);
    let stopped: string[] = [];
    if (holds()) {
      const { loop, stoppedSessions } = await startDrain(ctx, projectId, asked.limitMin);
      stopped = stoppedSessions;
      if (holds()) this.data.saveLoop(await advanceDrain(ctx, this.project(projectId), loop));
      // Its scouts are gone all the same, so their round is over.
      else this.data.saveLoop({ ...this.data.loopOrNew(projectId, ctx.now()), scout: loop.scout });
    }
    if (this.data.loop(projectId)?.drainAsked?.id === id)
      this.data.noteSwitch(projectId, { drainAsked: null });
    return stopped;
  }

  /**
   * Outside the factory modes, or while the global kill switch is on, there is nothing a drain
   * could do: 409 `drain_unavailable`, with the reason.
   */
  private assertCanDrain(projectId: string): void {
    if (!isFactoryMode(this.project(projectId).autonomyMode)) {
      throw conflict(
        "Only the software and dark factory finish their current work before stopping",
        DRAIN_UNAVAILABLE,
      );
    }
    if (this.deps.settings.get().factory.killSwitch) {
      throw conflict(
        "The global kill switch is on: every factory is stopped already",
        DRAIN_UNAVAILABLE,
      );
    }
  }

  /** Stops the project's agents now, and once more what a tick under way still started. */
  private async halt(projectId: string): Promise<string[]> {
    const { ctx } = this.deps;
    if (this.deps.isBusy(projectId))
      void this.deps.serialize(projectId, "stop after a tick", async () => {
        if (isStopped(ctx, projectId)) await this.carryOut(projectId);
      });
    return this.carryOut(projectId);
  }

  /** Stops the agents, with a start waiting until that is over. */
  private async carryOut(projectId: string, opts: { again?: boolean } = {}): Promise<string[]> {
    const halt = haltProject(this.deps.ctx, projectId, opts);
    const halts = this.halting.get(projectId) ?? new Set();
    this.halting.set(projectId, halts.add(halt));
    try {
      return await halt;
    } finally {
      halts.delete(halt);
      if (halts.size === 0) this.halting.delete(projectId);
    }
  }

  /** At once: a tick under way looks for it, so it doesn't end the drain any more (`loop.ts`). */
  private callOffDrain(projectId: string): void {
    this.data.noteSwitch(projectId, { drainAsked: null });
    const loop = this.data.loop(projectId);
    if (!loop?.drain) return;
    const state = loop.state === "draining" ? "idle" : loop.state;
    this.data.saveLoop({ ...loop, state, drain: null });
  }

  /** The switch is off: a stopped loop runs again. */
  private start(projectId: string): void {
    // The one about agents that didn't stop goes with them.
    const notice = this.deps.inbox.find(drainInboxId(projectId));
    if (notice?.status === "open") this.deps.inbox.close(notice, "resolved", { note: "resumed" });
    const loop = this.data.loopOrNew(projectId, this.deps.ctx.now());
    if (loop.state === "stopped" || loop.state === "draining" || loop.drain)
      this.data.saveLoop(releasedLoop(loop));
    this.deps.soon(projectId);
  }

  /** How the project is now, whatever became of what was asked. */
  private answer(projectId: string, stoppedSessions: string[] = []): KillSwitchResponse {
    const loop = this.data.loopOrNew(projectId, this.deps.ctx.now());
    const status = drainStatus(this.deps.ctx, projectId, loop);
    const on = this.project(projectId).killSwitch;
    return {
      on,
      stoppedSessions,
      draining: !on && status !== null,
      inFlight: on ? 0 : (status?.inFlight ?? 0),
      stillRunning: this.stillRunning(projectId),
    };
  }

  private project(projectId: string): Project {
    return this.deps.ctx.projects.get(projectId);
  }

  private get data() {
    return this.deps.ctx.store;
  }
}
