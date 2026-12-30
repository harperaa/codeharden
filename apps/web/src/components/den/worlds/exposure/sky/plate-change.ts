import { type Animator, ease } from "./animator";
import { mix } from "./math";
import type { SkyState } from "./sky-state";

/** How long yesterday's picture lies there before the shutter closes on it. */
const LIES_MS = 6500;

/**
 * Midnight. Yesterday's plate is taken out: the finished picture becomes a print and lies there for a
 * moment, then the shutter closes on it and opens on an empty one. `begin` starts the new day.
 */
export function takeOutPlate(state: SkyState, animator: Animator, begin: () => void): void {
  const { view } = state;
  state.frozen = true;
  const lying = view.print;
  animator.run(1200, (u) => {
    view.print = mix(lying, 1, u);
  });
  const open = () => {
    begin();
    view.shutter = 1;
    animator.run(
      1500,
      (u) => {
        view.shutter = 1 - u;
      },
      { ease: ease.soft, delay: 200 },
    );
  };
  const close = (u: number) => {
    view.shutter = u;
  };
  animator.run(190, close, { ease: ease.soft, delay: LIES_MS, done: open });
}
