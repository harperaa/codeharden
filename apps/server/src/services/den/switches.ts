import {
  type DenResumeResult,
  type DenStopResult,
  isFactoryMode,
  type KillSwitchMode,
  type Project,
} from "@codeden/contracts";
import type { FactoryService } from "../factory/factory-service";

/**
 * Stopping and starting every factory from the Den (§13.1), by the same kill switches as the full
 * app. The server goes through the projects itself, so a browser whose picture is out of date
 * leaves none out, and it knows from the event log which ones the Den stopped (`stoppedInDen`).
 * Starting again, from any device, wakes those and nothing else: a stop that was made anywhere
 * else, the global switch included, is released where it was made.
 */
export class DenSwitches {
  constructor(private readonly factory: FactoryService) {}

  /** Also the projects that are stopped already: stopping twice does no harm, a gap does. */
  async stop(mode: KillSwitchMode, only?: string): Promise<DenStopResult> {
    const result: DenStopResult = {
      ...{ halted: 0, draining: false, inFlight: 0 },
      ...{ failed: [], stillRunning: [] },
    };
    // The global switch has stopped everything at once: there is nothing left to finish.
    if (mode === "drain" && this.globalStop) return result;
    const projects = this.projects(only);
    const answers = await Promise.allSettled(
      projects.map((p) => this.factory.setKillSwitch(p.id, true, { mode, inDen: true })),
    );
    projects.forEach(({ id, name }, i) => {
      const answer = answers[i];
      // Also when somebody started it again before it had stopped.
      if (answer?.status !== "fulfilled" || !(answer.value.on || answer.value.draining)) {
        result.failed.push(name);
        return;
      }
      const { stillRunning: sessions } = answer.value;
      if (sessions.length > 0) result.stillRunning.push({ id, name, sessions });
      result.halted += answer.value.stoppedSessions.length;
      result.inFlight += answer.value.inFlight;
      result.draining ||= answer.value.draining;
    });
    return result;
  }

  async resume(only?: string): Promise<DenResumeResult> {
    const projects = this.projects(only);
    const held = projects.filter((p) => this.factory.toldToStop(p.id));
    const mine = held.filter((p) => this.loop(p)?.stoppedInDen);
    const answers = await Promise.allSettled(
      mine.map((p) => this.factory.setKillSwitch(p.id, false)),
    );
    const failed = mine.filter((_, i) => answers[i]?.status === "rejected");
    const stayed = projects.filter(
      (p) =>
        !failed.includes(p) &&
        (this.globalStop || (held.includes(p) && this.factory.toldToStop(p.id))),
    );
    const started = mine
      .filter((p) => !failed.includes(p) && !stayed.includes(p))
      .map((p) => ({ id: p.id, name: p.name, reason: this.loop(p)?.pausedReason ?? null }));
    return {
      running: started.filter((p) => p.reason === null).map((p) => p.name),
      // A pause has its own reason (a budget, failures) that starting again doesn't settle.
      paused: started.flatMap(({ reason, ...p }) => (reason === null ? [] : [{ ...p, reason }])),
      stayed: stayed.map(({ id, name }) => ({ id, name })),
      failed: failed.map((p) => p.name),
    };
  }

  private get globalStop(): boolean {
    return this.factory.ctx.settings.get().factory.killSwitch;
  }

  /** Every factory, or `only` that one. */
  private projects(only?: string): Project[] {
    return this.factory.ctx.projects
      .list()
      .filter((p) => isFactoryMode(p.autonomyMode) && (only === undefined || p.id === only));
  }

  private loop(project: Project) {
    return this.factory.data.loop(project.id);
  }
}
