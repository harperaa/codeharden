import { ease } from "./animator";
import { clamp, mix, smooth } from "./math";
import type { SkyState } from "./sky-state";

/** One step of the picture: how long since the last one, and how it may move. */
export interface Step {
  now: number;
  seconds: number;
  reduced: boolean;
  /** The page was asleep: nothing of what happened meanwhile is played. */
  slept: boolean;
}

/**
 * Further behind than this, in minutes, the sky jumps to now instead of turning there: the computer
 * slept, or the clock was changed. Hours that go by fast in the introduction stay well below it.
 */
const TOO_FAR = 45;

/** How far the last light on the ground is behind us while the people leave, 0..1..0. */
const comingUp = (state: SkyState) =>
  state.leaving ? Math.sin(Math.PI * clamp((state.site - 0.5) / 0.5)) : 0;

/** Lets the sky turn on to now. Returns how fast it is catching up, in minutes behind. */
export function followClock(state: SkyState, step: Step): number {
  const { view } = state;
  const goal = state.clock();
  const behind = goal - view.now;
  const jump = step.reduced || step.slept || Math.abs(behind) > TOO_FAR;
  view.now = jump ? goal : goal - behind * Math.exp(-step.seconds / 0.09);
  const speed = jump ? 0 : Math.abs(behind);
  view.rush += (clamp(speed / 5) * 0.8 - view.rush) * Math.min(1, step.seconds * 6);
  if (view.rush < 0.01) view.rush = 0;
  view.rush = Math.max(view.rush, comingUp(state) * 0.9);
  return speed;
}

/** The ground's lights, and how dark that leaves the sky. */
export function lightTheSite(state: SkyState): void {
  const { view } = state;
  view.deep = smooth(state.site, 0.45, 1);
  view.town = 1 - smooth(state.site, 0.03, 0.55);
  const ownWindow = 1 - smooth(state.site, 0.52, 0.56);
  view.window = Math.max(ownWindow, state.talking, state.called);
}

/** The arc somebody looks at, and how much of their light the others keep. */
export interface Focus {
  id: string;
  others: number;
}

/** Lets what is not looked at step back. True while anything still changes. */
export function stepBack(state: SkyState, focus: Focus | null, step: Step): boolean {
  const { view } = state;
  const approach = (from: number, to: number, speed: number) =>
    step.reduced ? to : mix(from, to, Math.min(1, step.seconds * speed));
  let changing = false;
  for (const [id, look] of state.looks) {
    const goal = focus && focus.id !== id ? focus.others : 1;
    if (Math.abs(look.dim - goal) < 0.01) {
      look.dim = goal;
      continue;
    }
    look.dim = approach(look.dim, goal, 11);
    changing = true;
  }
  // While the factory only finishes what it has, the other stars go out around it.
  const finishing = state.engine.state.draining ? 0.45 : 1;
  const looking = focus ? 0.22 + focus.others * 0.65 : 1;
  const goal = looking * finishing * (1 + comingUp(state) * 0.9);
  if (Math.abs(view.background - goal) > 0.01) {
    view.background = approach(view.background, goal, 7);
    changing = true;
  }
  return changing;
}

/** The opening: today's plate exposes itself, from midnight to now, under a running clock. */
export class DayOpening {
  private readonly at = performance.now();
  private readonly ms: number;
  private hurried = 0;

  constructor(
    private readonly state: SkyState,
    private readonly tell: (minute: number) => void,
    private readonly done: () => void,
  ) {
    // An early morning has little to show, so it takes less time.
    this.ms = 1700 + 1900 * clamp(state.clock() / 300);
    state.view.now = 0;
    state.view.open = 0;
    state.opening = true;
  }

  /** Somebody is already typing: it ends soon. */
  hurry(): void {
    this.hurried = Math.max(this.hurried, this.at + this.ms * 0.8 - performance.now());
  }

  /** Moves on; false once it is over. */
  step({ now, seconds }: Step): boolean {
    const { view } = this.state;
    const u = clamp((now - this.at + this.hurried) / this.ms);
    const before = view.now;
    view.now = this.state.clock() * ease.inOut(clamp((u - 0.06) / 0.94));
    view.open = ease.soft(clamp(u / 0.5));
    view.rush = clamp((view.now - before) / Math.max(seconds, 0.001) / 260);
    this.tell(view.now);
    if (u < 1) return true;
    this.state.opening = false;
    view.rush = 0;
    this.done();
    return false;
  }
}
