import type { DenProject } from "@codeden/contracts";
import type { DenState } from "../model/engine";
import type { Room } from "../model/room";
import { ASKED_AGAIN } from "../model/typed";
import type { Conversation } from "./conversation";
import { drainedOut, type Facts } from "./facts";
import { Switches } from "./kill-switch";
import { STOP_LABELS, stopNeed } from "./needs";
import type { LiveActions } from "./ports";
import { cutShortLine, drainedLine, type OnlyOne, type Said, STOPPING } from "./sayings";

/**
 * Stopping the factory of a room and starting it again: the question which way, what came of it,
 * and what is said about it. The question is open only while the person is in the room, and it is
 * always about that room's factory.
 */
export class Stopping {
  private readonly switches: Switches;
  /** "Stop everything" was said in the room of one factory: the open question is about all. */
  private isAboutAll = false;
  /** The factories as they were last seen finishing their work before they stop. */
  private drain: Facts | null = null;

  constructor(
    private readonly talk: Conversation,
    private readonly state: DenState,
    private readonly room: Room,
    actions: Pick<LiveActions, "stop" | "resume" | "refresh">,
    private readonly on: {
      now: () => number;
      /** Every factory there is, whichever the room is about. */
      projects: () => readonly DenProject[];
      settle: () => void;
    },
  ) {
    this.switches = new Switches(actions, (said) => this.tell(said));
  }

  /** The factory of the room, when there are others besides it. */
  private get onlyOne(): (OnlyOne & { id: string }) | null {
    const projects = this.on.projects();
    const one =
      projects.length > 1 ? projects.find((p) => p.id === this.room.projectId) : undefined;
    if (!one) return null;
    const isRunning = (p: DenProject) => !p.killSwitch && p.loopState !== "stopped";
    return {
      id: one.id,
      name: one.name,
      othersRun: projects.some((p) => p !== one && isRunning(p)),
    };
  }

  /** Whether "go" has something to start: a stop that holds, or one that is on its way. */
  get canResume(): boolean {
    const { stopped, draining, projects } = this.state;
    return (
      stopped || draining || this.switches.asked === "stop" || projects.some((p) => p.stoppedInDen)
    );
  }

  /** `all`: every factory, although the room is about one. */
  ask(all = false): void {
    if (this.talk.asking("stop")) return;
    this.talk.say(...this.question(all));
    this.on.settle();
  }

  private question(all: boolean): Parameters<Conversation["say"]> {
    if (this.on.projects().length === 0)
      return ["No factory is running yet, so there is nothing to stop."];
    this.isAboutAll = all;
    const one = all ? null : this.onlyOne;
    // They aren't in this picture, so how much is in flight in them isn't known here.
    const isElsewhere = this.state.projects.length === 0 || (all && this.onlyOne !== null);
    // Only when that is sure: a picture that may be old never keeps anyone from stopping.
    const { stopped, offline } = this.state;
    if (stopped && !offline && this.switches.asked !== "go" && !isElsewhere)
      return ["It's already stopped. Say go when you want it to carry on."];
    const inFlight = isElsewhere ? 1 : this.state.today.inFlight;
    const need = stopNeed(inFlight, `stop-${this.room.key}-${this.on.now()}`, one);
    if (isElsewhere)
      need.question =
        "Shall I let the work in flight in all your factories finish first, or stop right now?";
    return [need.question, need];
  }

  /** `said`: what the person typed, in place of the answer's own words. `all`: that named them all. */
  async stop(how: "drain" | "now", said?: string, all = false): Promise<void> {
    const label = STOP_LABELS[how];
    const asked = this.talk.asking("stop");
    if (asked) {
      this.talk.hear(said ?? label);
      this.talk.answered(asked, label);
    }
    const { offline, today, projects } = this.state;
    const isWorking = today.working > 0 || projects.some((p) => p.scout !== null);
    // Ending the agents takes some seconds, and nobody should wonder whether they were heard.
    if (how === "now" && isWorking && !offline && this.switches.asked !== "stop")
      this.talk.say(STOPPING);
    this.on.settle();
    const one = this.isAboutAll || all ? null : this.onlyOne;
    this.isAboutAll = false;
    await this.switches.stop(how, one);
  }

  async resume(): Promise<void> {
    this.dismiss();
    this.on.settle();
    await this.switches.resume(this.onlyOne?.id ?? null);
  }

  /** Anything but an answer closes the question, so a later "now" can never stop the factory. */
  dismiss(): void {
    const asked = this.talk.asking("stop");
    if (asked) this.talk.answered(asked, "Carry on");
  }

  /** What came of the switches. A question that is open meanwhile stays the last thing said. */
  private tell(said: Said): void {
    const open = this.talk.asking("stop");
    this.talk.point(said);
    if (open?.need) {
      this.talk.answered(open, ASKED_AGAIN);
      this.talk.say(open.text, open.need);
    }
    this.on.settle();
  }

  /** A snapshot arrived that is newer than the last. */
  seen(): void {
    this.switches.seen();
  }

  /** Whether a stop from here is on its way: read before `seen`. */
  get isUnderway(): boolean {
    return this.switches.asked === "stop";
  }

  /** Tells that the last agent has stopped, once; not at all when the stop was called off. */
  follow(next: Facts, wasUnderway: boolean): void {
    if (next.draining) this.drain = next;
    if (!this.drain || next.draining) return;
    if (next.stopped) {
      if (drainedOut(this.drain, next)) this.talk.say(drainedLine(this.onlyOne));
      // What stopped it from here says so itself.
      else if (!wasUnderway) this.talk.say(cutShortLine(this.onlyOne));
    } else if (next.projects.every((p) => p.loopState === "stopped") && !wasUnderway) return;
    this.drain = null;
  }
}
