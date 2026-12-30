import { create } from "zustand";

/**
 * The one way into the factory tutorial (§13), for the introduction, the empty Den and the cog.
 * It shows the offer, or carries on with the tutorial that was put aside; nothing is made before
 * the person says yes to it. The Den opens it once it is on screen, now or next.
 */
export function startTutorial(): void {
  useTutorialStart.setState({ wanted: true });
}

/** Whether the tutorial was asked for and isn't open yet. Read by `use-tutorial.ts`. */
export const useTutorialStart = create<{ wanted: boolean }>()(() => ({ wanted: false }));
