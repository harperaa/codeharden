import { pageHidden } from "@/lib/page-hidden";
import type { DenEmitter } from "../model/emitter";
import type { ActivityKind, DenState, DenWork } from "../model/engine";
import { changesBetween } from "./diff";
import { type Facts, todayOf } from "./facts";
import { pausedOf, waitsForPerson } from "./sayings";

/** The questions, and every factory that stays paused until the person resumes it. */
const needsYou = ({ projects }: Facts, asked: number): number =>
  asked + pausedOf(projects).filter(waitsForPerson).length;

/**
 * The factories' side of the state: what the last snapshot said, and the work objects the worlds
 * hold on to. It tells what changed, each thing once.
 */
export class Picture {
  facts: Facts | null = null;
  private works = new Map<string, DenWork>();

  constructor(
    private readonly state: DenState,
    private readonly emitter: DenEmitter,
  ) {}

  work(id: string | null): DenWork | undefined {
    return id === null ? undefined : this.works.get(id);
  }

  /** Shows new facts. `asked`: how many questions wait for the person now. */
  take(next: Facts, asked: number): void {
    const changes = changesBetween(this.facts, next);
    this.facts = next;
    this.show(next, needsYou(next, asked));
    for (const { name, event } of changes) {
      // The worlds hold the kept objects, not the ones a snapshot was made of.
      const kept = "work" in event ? { ...event, work: this.works.get(event.work.id) } : event;
      this.emitter.emit(name, kept as never);
    }
  }

  /** Puts the facts into the state. Work keeps its object for as long as it is shown. */
  private show(facts: Facts, waiting: number): void {
    const works = new Map<string, DenWork>();
    for (const work of facts.works) {
      const kept = this.works.get(work.id);
      const doing = work.state === "working" ? (kept?.doing ?? null) : null;
      works.set(work.id, kept ? Object.assign(kept, work, { doing }) : { ...work, doing });
    }
    this.works = works;
    const { projects, dayStart, factory, stopped, draining } = facts;
    const shown = [...works.values()];
    Object.assign(this.state, {
      dayStart,
      factory,
      projects,
      stopped,
      draining,
      works: shown,
      today: todayOf(facts, shown, waiting),
    } satisfies Partial<DenState>);
  }

  /** What the agent on a piece of work does. `isNew`: it has just begun, and is acted out. */
  activity(
    sessionId: string,
    { kind, label, weight }: { kind: ActivityKind; label: string; weight: number },
    isNew: boolean,
  ): void {
    const work = this.state.works.find((w) => w.raw.activeSessionId === sessionId);
    if (work?.state !== "working") return;
    work.doing = label;
    if (isNew && !pageHidden()) this.emitter.emit("activity", { work, kind, label, weight });
  }

  /** What a piece of work asked was answered here, which counts at once. */
  settled(workId: string | null, asked: number): void {
    if (this.facts)
      this.state.today = { ...this.state.today, needsYou: needsYou(this.facts, asked) };
    const work = this.work(workId);
    const fact = this.facts?.works.find((w) => w.id === workId);
    if (!work || !fact || !this.facts) return;
    // The facts say so too, or the next snapshot would tell it a second time.
    const settled = { need: null, state: work.state === "needs" ? "waiting" : work.state } as const;
    this.facts = {
      ...this.facts,
      works: this.facts.works.map((w) => (w === fact ? { ...w, ...settled } : w)),
    };
    Object.assign(work, settled);
    this.emitter.emit("settled", { work });
  }
}
