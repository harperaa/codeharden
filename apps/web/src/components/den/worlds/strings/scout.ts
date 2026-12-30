import type { DenProject } from "@codeden/contracts";
import { words } from "../../model/words";
import type { Instrument } from "./instrument";
import type { Strand } from "./strand";

interface Finger {
  angle: number;
  /** Its way along the arc, and how much of it is there (it fades in and out). */
  time: number;
  presence: number;
  /** Seconds it stays where it found something. */
  pause: number;
  looking: boolean;
  touched: Strand | null;
}

/**
 * The scout of a dark factory: a fingertip that goes along the resting strings of its project and
 * lights each one it passes, only while it is really looking.
 */
export class Scouts {
  private readonly fingers = new Map<string, Finger>();
  constructor(private readonly it: Instrument) {}

  reset(): void {
    this.fingers.clear();
    if (this.it.engine.state.stopped) return;
    for (const project of this.it.engine.state.projects)
      this.look(project, project.scout?.phase ?? null);
  }

  look(project: DenProject, phase: "planning" | "reviewing" | "filing" | null): void {
    const looking = phase === "planning" || phase === "reviewing";
    const finger = this.fingers.get(project.id);
    if (finger) finger.looking = looking;
    else if (looking)
      this.fingers.set(project.id, {
        angle: this.it.side(project.id).middle,
        time: 0,
        presence: 0,
        pause: 0,
        looking,
        touched: null,
      });
  }

  /** It stops where it found something, and says so. */
  found(project: DenProject, count: number): void {
    const { it } = this;
    const strand = it.restingAt(this.angleOf(project.id) ?? it.side(project.id).middle);
    const finger = this.fingers.get(project.id);
    if (finger) finger.pause = 0.55;
    strand.hum = it.space.still ? 0 : 5;
    strand.glow = 1.6;
    strand.tone.working = 1;
    strand.toneRate = 1.6;
    it.sound.touch(strand, 0.5);
    const things = count === 1 ? "something" : `${words(count)} things`;
    it.sayBeside(`Found ${things} in ${project.name}`, strand, { seconds: 2.2 });
  }

  angleOf(projectId: string): number | undefined {
    return this.fingers.get(projectId)?.angle;
  }

  /** Where they are, for the light they carry. */
  *lights(): Generator<{ angle: number; power: number }> {
    for (const { angle, presence, pause } of this.fingers.values())
      yield { angle, power: (pause > 0 ? 3.4 : 1.7) * presence };
  }

  step(seconds: number): boolean {
    const { it } = this;
    for (const [id, finger] of this.fingers) {
      const { middle, width } = it.side(id);
      const target = finger.looking ? 1 : 0;
      finger.presence += (target - finger.presence) * (1 - Math.exp(-seconds * 5));
      if (!finger.looking && finger.presence < 0.02) {
        this.fingers.delete(id);
        continue;
      }
      if (finger.pause > 0) finger.pause -= seconds;
      else if (!it.space.still) finger.time += seconds * 0.42;
      finger.angle = middle + Math.sin(finger.time * 2.2 - 1.2) * width * 0.5;
      const strand = it.restingAt(finger.angle);
      if (strand === finger.touched) continue;
      finger.touched = strand;
      if (!it.space.still) strand.hum = Math.max(strand.hum, 3.4 * finger.presence);
      strand.tone.working = Math.max(strand.tone.working, finger.presence);
      strand.toneRate = 2.4;
      strand.glow = Math.max(strand.glow, 0.95 * finger.presence);
      strand.glowAt = 0.55;
      it.sound.touch(strand, 0.16 * finger.presence);
    }
    // With reduced motion the finger rests, so nothing has to be drawn for it.
    return this.fingers.size > 0 && !(it.space.still && this.settled());
  }
  private settled(): boolean {
    return [...this.fingers.values()].every((f) => f.looking && f.presence > 0.98);
  }
}
