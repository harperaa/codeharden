import { useEffect } from "react";
import "./pointing.css";

/**
 * What the guide is talking about right now. It lights up until the person has done what was
 * asked, so nobody has to look for what a sentence means.
 *
 * - `edges`: the edges of the screen, which bring up the controls.
 * - `controls`: the stop and the cog, the moment they come up.
 * - `stop`: the switch that stops the factory.
 * - `worlds`, `dark`, `full-app`: something behind the cog. The cog is lit until its panel is
 *   open, and then the thing itself: the worlds, the dark factory, the way to the full app.
 */
export type Pointed = "edges" | "controls" | "stop" | "worlds" | "dark" | "full-app";

/**
 * Lights it up (`pointing.css`). On the page itself, because the cog's panel and the dialogs it
 * opens stand outside the Den's own element.
 */
export function usePointing(at: Pointed | null): void {
  useEffect(() => {
    if (!at) return;
    const { dataset } = document.documentElement;
    dataset.point = at;
    return () => {
      delete dataset.point;
    };
  }, [at]);
}
