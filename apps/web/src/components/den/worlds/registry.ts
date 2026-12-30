import type { DenWorldId } from "@codeden/contracts";
import type { MountWorld } from "../model/engine";

/** One of the Den's worlds, as the picker lists it. Its code loads only when it is chosen. */
export interface WorldEntry {
  id: DenWorldId;
  name: string;
  line: string;
  /** Whether it draws with WebGL 2; without it the Den falls back to one that doesn't. */
  webgl: boolean;
  /** Whether it can be heard; the switch is the world's own (`WorldHost.addSetting`). */
  sound: boolean;
}

export const WORLDS: WorldEntry[] = [
  {
    id: "lights",
    name: "Lights out",
    line: "A factory in the dark, seen by the light of its own work",
    webgl: true,
    sound: true,
  },
  {
    id: "exposure",
    name: "Exposure",
    line: "The day as one long photograph of the night sky",
    webgl: true,
    sound: false,
  },
  {
    id: "sentence",
    name: "The sentence",
    line: "Everything that is happening, in one line",
    webgl: false,
    sound: false,
  },
  {
    id: "strings",
    name: "Strings",
    line: "An instrument the factory plays",
    webgl: true,
    sound: true,
  },
];

/** The world to show when the chosen one can't run here: it needs no WebGL. */
export const FALLBACK_WORLD: DenWorldId = "sentence";

/** Every world is its own chunk, so choosing one downloads only that one. */
const LOAD: Record<DenWorldId | "plain", () => Promise<{ mount: MountWorld }>> = {
  lights: () => import("./lights"),
  exposure: () => import("./exposure"),
  sentence: () => import("./sentence"),
  strings: () => import("./strings"),
  plain: () => import("./plain"),
};

export async function loadWorld(id: DenWorldId | "plain"): Promise<MountWorld> {
  return (await LOAD[id]()).mount;
}

let webgl: boolean | null = null;
/** Whether this browser can draw WebGL 2 at all; asked once. */
export function hasWebgl(): boolean {
  return webgl ?? askForWebgl();
}

/** The same, asked now: a browser can switch it off for a page, and on again. */
export function askForWebgl(): boolean {
  webgl = document.createElement("canvas").getContext("webgl2") !== null;
  return webgl;
}
