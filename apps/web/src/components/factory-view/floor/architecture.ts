import { type BoxGeometry, Group, MeshBasicMaterial } from "three";
import type { Rgb } from "@/lib/oklch";
import type { Box, LayoutZone } from "../scene/layout";
import { at, type Kit } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * The building's shell on both storeys (#476): the back and left walls with a lower panel, thin
 * cladding joints and a beam along the top, the pillars and lamp housings of each bay, and the
 * window band on the left. Neutral throughout: the lamps themselves, which say whether a station
 * is at work, are `station-lights.ts`. Solid parts are one draw call, the panes another.
 */

/** Cladding joints sit this far apart. */
const JOINT = 0.62;
/** The lower panel's height, as a share of the wall's. */
const PANEL = 0.34;
/** Where a lamp housing hangs: this far under the wall's top and out from it. */
export const HOUSING = { drop: 0.04, out: 0.13, h: 0.07, d: 0.2 } as const;

/** Where the pillars stand along the back wall: at the middle of each walkway, or evenly. */
function pillars(x0: number, x1: number, zones: readonly LayoutZone[] | null): number[] {
  if (zones) return zones.slice(1).map((z) => z.x0 - 0.5);
  const n = Math.max(2, Math.round((x1 - x0) / 3));
  return Array.from({ length: n - 1 }, (_, i) => x0 + ((i + 1) * (x1 - x0)) / n);
}

export function architecture(
  bounds: Box,
  height: number,
  zones: readonly LayoutZone[] | null,
  lamps: readonly { x: number; w: number }[],
  p: FloorPalette,
  kit: Kit,
  unit: BoxGeometry,
): Group {
  const { x0, x1, z0, z1 } = bounds;
  const width = x1 - x0;
  const depth = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const solid: ReturnType<typeof at>[] = [];
  const tints: Rgb[] = [];
  const panes: ReturnType<typeof at>[] = [];
  const paneTints: Rgb[] = [];
  const part = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    tint: Rgb,
    lit = false,
  ) => {
    (lit ? panes : solid).push(at(x, y, z, 0, [w, h, d]));
    (lit ? paneTints : tints).push(tint);
  };
  const upper = !zones;
  const T = 0.12;

  // The base under the floor: a recessed skirt with a lighter lip, so an edge catches the light.
  const under = upper ? -0.16 : 0;
  part(cx, under - 0.16, cz, width + 0.2, 0.28, depth + 0.2, p.panel);
  part(cx, under - 0.035, cz, width + 2 * T + 0.06, 0.07, depth + 2 * T + 0.06, p.edge);

  // Walls, back and left, each a lower panel and a plain field above it.
  const panelH = height * PANEL;
  const wall = (x: number, z: number, w: number, d: number) => {
    part(x, (height + panelH) / 2, z, w, height - panelH, d, p.wall);
    part(x, panelH / 2, z, w, panelH, d, p.panel);
  };
  wall(cx - T / 2, z0 - T / 2, width + T, T);
  wall(x0 - T / 2, cz, T, depth);
  part(cx, panelH, z0 + 0.012, width, 0.03, 0.024, p.steel);
  for (let x = x0 + JOINT; x < x1 - 0.1; x += JOINT)
    part(x, (height + panelH) / 2, z0 + 0.003, 0.014, height - panelH - 0.08, 0.006, p.panel);

  // The beam along the top reads as the cut edge of the model.
  part(cx - T / 2, height + 0.02, z0 - T / 2, width + T + 0.06, 0.06, T + 0.06, p.edge);
  part(x0 - T / 2, height + 0.02, cz + 0.015, T + 0.06, 0.06, depth + 0.03, p.edge);
  part(x1 + T / 2, height / 2, z0 - T / 2, T, height, T, p.edge);

  for (const x of pillars(x0, x1, zones)) {
    part(x, height / 2, z0 + 0.04, 0.16, height, 0.08, p.wall);
    part(x, 0.09, z0 + 0.05, 0.22, 0.18, 0.1, p.steel);
  }
  for (const l of lamps)
    part(l.x, height - HOUSING.drop, z0 + HOUSING.out, l.w + 0.1, HOUSING.h, HOUSING.d, p.sign);

  // The window band on the left wall: a dark reveal, two rows of panes and a sill.
  const count = Math.max(2, Math.round((depth - 0.3) / 0.68));
  const pitch = (depth - 0.3) / count;
  part(x0 + 0.006, height * 0.64, cz, 0.012, height * 0.56, depth - 0.2, p.sign);
  for (let i = 0; i < count; i++) {
    const z = z0 + 0.15 + (i + 0.5) * pitch;
    part(x0 + 0.014, height * 0.755, z, 0.012, height * 0.27, pitch - 0.06, p.pane[0], true);
    part(x0 + 0.014, height * 0.485, z, 0.012, height * 0.21, pitch - 0.06, p.pane[1], true);
  }
  part(x0 + 0.05, height * 0.35, cz, 0.1, 0.035, depth - 0.14, p.steel);

  const group = new Group();
  const shell = kit.instanced(unit, kit.matte(null), solid, tints);
  const glazing = kit.instanced(
    unit,
    kit.own(new MeshBasicMaterial({ toneMapped: false })),
    panes,
    paneTints,
    {},
  );
  if (shell) group.add(shell);
  if (glazing) group.add(glazing);
  return group;
}
