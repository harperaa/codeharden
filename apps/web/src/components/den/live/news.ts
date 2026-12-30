import type { DenProject } from "@codeden/contracts";
import type { DenState } from "../model/engine";
import type { Conversation } from "./conversation";
import type { LiveActions, LiveData } from "./ports";
import {
  elsewhereLine,
  exceptLine,
  LAST_STOPPED,
  only,
  type Paused,
  pausedLine,
  pausedOf,
  statusLine,
  stillRunningIn,
  toGoLine,
  together,
} from "./sayings";

/** What the news is made from, besides the state. */
export type Heard = Pick<LiveData, "elsewhere"> & { isStuck: boolean };

/**
 * Stopping the agents takes some seconds, and up to this long when one has to be ended by force.
 * After that, it didn't work.
 */
const STOPPING_MS = 25_000;

/**
 * What the person has to know and nobody asks them: a factory that paused, an agent that didn't
 * stop, and a question of a session the Den doesn't show, which counts in the tab's title and
 * chimes. Each is said once, with the way there.
 */
export class News {
  /** What the full app asks about, and the person was told of here. */
  private elsewhere: ReadonlySet<string> = new Set();
  /** Why a factory is paused, by project, for the pauses the person was told of. */
  private readonly paused = new Map<string, string>();
  /** Since when agents run although everything was stopped, and whether the person knows. */
  private running: { since: number; isTold: boolean } | null = null;
  /** Stops from here that are being carried out: their own answer says what came of them. */
  private stopping = 0;

  constructor(
    private readonly talk: Conversation,
    private readonly state: DenState,
    private readonly now: () => number,
    /** The factories of the room. */
    private readonly everyone: () => readonly DenProject[],
  ) {}

  /** The first words of a visit, or at the factory somebody went to: how everything stands. */
  open({ elsewhere, isStuck }: Heard, opener?: string): void {
    const { projects } = this.state;
    const paused = pausedOf(this.everyone());
    const running = stillRunningIn(projects);
    if (running.length > 0) this.running = { since: this.now(), isTold: isStuck };
    const isMore = elsewhere.length > 0;
    const stop = isStuck ? exceptLine(running) : only(toGoLine(running));
    this.talk.point(
      together(
        running.length > 0 ? stop : only(statusLine(this.state, isMore, opener)),
        ...paused.map((p) => pausedLine(p)),
        ...(isMore ? [elsewhereLine(elsewhere)] : []),
      ),
    );
    this.know(paused);
    this.elsewhere = new Set(elsewhere.map((i) => i.id));
  }

  /**
   * What is new since then. Never on top of a question that is open, or of an answer that is on its
   * way or being read: whoever calls this sees to that, and what isn't told stays new.
   */
  tell({ elsewhere, isStuck }: Heard): void {
    if (this.talk.asking("need") || this.talk.asking("stop")) return;
    this.tellRunning(isStuck);
    // While it is stopped nobody can tell whether the pause is over.
    for (const { id, loopState } of this.everyone())
      if (loopState !== "paused" && loopState !== "stopped") this.paused.delete(id);
    const paused = pausedOf(this.everyone()).filter((p) => this.paused.get(p.id) !== p.reason);
    if (paused.length > 0) this.talk.point(together(...paused.map((p) => pausedLine(p))));
    this.know(paused);
    const isNews = elsewhere.some((i) => !this.elsewhere.has(i.id));
    this.elsewhere = new Set(elsewhere.map((i) => i.id));
    if (isNews) this.talk.point(elsewhereLine(elsewhere));
  }

  /** The same actions, whose own answers count as told: they are said right after. */
  heeding({ stop, resume, refresh }: Pick<LiveActions, "stop" | "resume" | "refresh">) {
    return {
      refresh,
      stop: async (how: "drain" | "now", projectId: string | null) => {
        this.stopping += 1;
        try {
          const result = await stop(how, projectId);
          if (result.stillRunning.length > 0) this.running = { since: this.now(), isTold: true };
          return result;
        } finally {
          this.stopping -= 1;
        }
      },
      resume: async (projectId: string | null) => {
        const result = await resume(projectId);
        this.know(result.paused);
        return result;
      },
    };
  }

  /** An agent that goes on after a stop, wherever that was made, and that it has stopped at last. */
  private tellRunning(isStuck: boolean): void {
    const running = stillRunningIn(this.state.projects);
    if (running.length === 0) {
      if (this.running?.isTold && this.state.stopped) this.talk.say(LAST_STOPPED);
      this.running = null;
      return;
    }
    this.running ??= { since: this.now(), isTold: false };
    const isOver = isStuck || this.now() - this.running.since >= STOPPING_MS;
    if (this.running.isTold || this.stopping > 0 || !isOver) return;
    this.running.isTold = true;
    this.talk.point(exceptLine(running));
  }

  private know(paused: readonly Paused[]): void {
    for (const { id, reason } of paused) this.paused.set(id, reason);
  }
}
