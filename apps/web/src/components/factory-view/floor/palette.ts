import { useEffect, useState } from "react";
import { cssToSrgb, oklchToSrgb, type Rgb } from "@/lib/oklch";
import type { AgentRole } from "../scene/agents";

/**
 * Floor mode's colours (#420), from the app's theme: the accents are the theme's own tokens, read
 * from its CSS variables, and the hall's surfaces follow the light or dark theme. The building is
 * a quiet slate close to the app's background, so that amber, the brand's colour, is left to say
 * one thing: something here is active or needs you. Read at mount and again whenever the theme
 * changes, so both themes look right.
 */

export interface FloorPalette {
  dark: boolean;
  floor: Rgb;
  wall: Rgb;
  /** The theme's primary colour, for what is active or selected. */
  lane: Rgb;
  /** Painted lines on the floor: neutral, so they never read as a signal. */
  line: Rgb;
  /** The walls' lower panels, a shade under the wall. */
  panel: Rgb;
  /** The cut edges of walls and floors, a shade over them. */
  edge: Rgb;
  /** The base the building stands on, and the page behind it at its brightest and darkest. */
  plinth: Rgb;
  backdrop: { near: string; mid: string; far: string };
  /** A station's lamps: warm while someone works there, cool and low on standby. */
  glow: { warm: Rgb; standby: Rgb };
  /** Window panes, upper and lower. */
  pane: [Rgb, Rgb];
  /** A plant's leaves. */
  leaf: Rgb;
  /** Painted zone names on the floor. */
  paint: string;
  sky: Rgb;
  /** Steel: desk legs, frames, posts. */
  steel: Rgb;
  /** Desk and workbench tops. */
  desk: Rgb;
  bench: Rgb;
  laptop: Rgb;
  wood: Rgb;
  paper: Rgb;
  belt: Rgb;
  glass: Rgb;
  sign: Rgb;
  signInk: string;
  hazard: Rgb;
  /** Desk props: the bug in the jar and the reviewer's pen. */
  red: Rgb;
  /** Desk props: polished metal (a wrench, a jar's lid, a clip), bright against any desk top. */
  chrome: Rgb;
  /** Desk props: a blueprint roll. */
  blueprint: Rgb;
  /** Desk props: sticky notes, in turn. */
  notes: Rgb[];
  /** The signal tower's lamps, lit. */
  lamp: { green: Rgb; amber: Rgb; red: Rgb };
  /** The tip light at rest: warm white. */
  tip: Rgb;
  /** Eyes and mouth. */
  ink: Rgb;
  /** Accessory and badge rim colour per role. */
  accent: Record<AgentRole, Rgb>;
  /** Repair bay crates by kind. */
  crate: { retry: Rgb; stuck: Rgb; merge: Rgb };
  /** The room's light in this theme: strengths, and the colours it comes in. */
  light: {
    key: number;
    fill: number;
    rim: number;
    /** Reflections from the studio around the scene. */
    studio: number;
    warm: Rgb;
    cool: Rgb;
    ground: Rgb;
  };
}

const ok = (l: number, c: number, h: number): Rgb => oklchToSrgb(l, c, h);

/** A theme variable's colour, else the fallback (the token's value in the issue's table). */
function token(style: CSSStyleDeclaration | null, name: string, fallback: Rgb): Rgb {
  const value = style?.getPropertyValue(name).trim();
  return (value && cssToSrgb(value)) || fallback;
}

/** The palette for the document's current theme. */
export function readPalette(
  root: HTMLElement | null = globalThis.document?.documentElement,
): FloorPalette {
  const dark = root?.classList.contains("dark") ?? false;
  const style = root ? getComputedStyle(root) : null;
  const primary = token(style, "--primary", ok(0.66, 0.165, 58));
  const chart2 = token(style, "--chart-2", ok(0.6, 0.13, 230));
  const chart3 = token(style, "--chart-3", ok(0.62, 0.14, 155));
  const chart4 = token(style, "--chart-4", ok(0.6, 0.17, 300));
  return {
    dark,
    floor: dark ? ok(0.42, 0.022, 262) : ok(0.8, 0.01, 258),
    wall: dark ? ok(0.5, 0.026, 262) : ok(0.88, 0.008, 258),
    panel: dark ? ok(0.41, 0.018, 263) : ok(0.77, 0.012, 258),
    edge: dark ? ok(0.585, 0.022, 260) : ok(0.96, 0.004, 258),
    plinth: dark ? ok(0.335, 0.011, 264) : ok(0.78, 0.01, 258),
    backdrop: dark
      ? { near: "#262a32", mid: "#16181d", far: "#0f1115" }
      : { near: "#fbfcfe", mid: "#e9ecf1", far: "#dce0e7" },
    glow: {
      warm: dark ? ok(0.82, 0.145, 70) : ok(0.86, 0.12, 74),
      standby: dark ? ok(0.62, 0.035, 255) : ok(0.95, 0.012, 250),
    },
    pane: dark
      ? [ok(0.5, 0.055, 245), ok(0.36, 0.045, 250)]
      : [ok(0.88, 0.05, 235), ok(0.8, 0.06, 240)],
    leaf: dark ? ok(0.52, 0.075, 152) : ok(0.6, 0.1, 150),
    lane: primary,
    line: dark ? ok(0.68, 0.012, 258) : ok(0.62, 0.015, 258),
    paint: dark ? "rgba(233, 237, 244, 0.82)" : "rgba(38, 46, 60, 0.72)",
    sky: ok(0.98, 0.012, 85),
    steel: dark ? ok(0.66, 0.014, 258) : ok(0.72, 0.01, 255),
    desk: dark ? ok(0.62, 0.072, 60) : ok(0.76, 0.06, 68),
    bench: dark ? ok(0.52, 0.022, 252) : ok(0.66, 0.02, 250),
    laptop: ok(0.33, 0.01, 260),
    wood: dark ? ok(0.68, 0.088, 66) : ok(0.72, 0.08, 70),
    paper: ok(0.95, 0.012, 88),
    belt: ok(0.27, 0.006, 260),
    glass: ok(0.86, 0.03, 225),
    sign: dark ? ok(0.235, 0.012, 264) : ok(0.3, 0.015, 262),
    signInk: "#f5f3ee",
    hazard: dark ? ok(0.76, 0.115, 88) : ok(0.82, 0.13, 90),
    red: ok(0.6, 0.21, 27),
    chrome: ok(0.88, 0.008, 250),
    blueprint: ok(0.52, 0.13, 255),
    notes: [ok(0.9, 0.15, 98), ok(0.8, 0.12, 350), ok(0.84, 0.1, 200)],
    lamp: { green: ok(0.72, 0.17, 155), amber: ok(0.8, 0.16, 70), red: ok(0.65, 0.2, 25) },
    tip: ok(0.85, 0.02, 80),
    ink: cssToSrgb("#1D2129") as Rgb,
    accent: {
      builder: dark ? ok(0.72, 0.135, 62) : primary,
      reviewer: chart2,
      rebaser: chart4,
      integrator: chart4,
      pm: chart3,
      scout: ok(0.66, 0.11, 195),
      area: ok(0.74, 0.09, 195),
    },
    crate: { retry: ok(0.8, 0.16, 70), stuck: ok(0.65, 0.2, 25), merge: primary },
    light: {
      key: dark ? 3.1 : 1.95,
      fill: dark ? 2.2 : 1.3,
      rim: dark ? 1.5 : 0.7,
      studio: dark ? 0.7 : 0.5,
      warm: ok(0.95, 0.034, 76),
      cool: ok(0.84, 0.03, 260),
      ground: dark ? ok(0.46, 0.02, 60) : ok(0.8, 0.02, 80),
    },
  };
}

/** The palette, read again whenever the theme changes (the root's `dark` class or style). */
export function useFloorPalette(): FloorPalette {
  const [palette, setPalette] = useState(readPalette);
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setPalette(readPalette(root)));
    observer.observe(root, { attributes: true, attributeFilter: ["class", "style"] });
    return () => observer.disconnect();
  }, []);
  return palette;
}
