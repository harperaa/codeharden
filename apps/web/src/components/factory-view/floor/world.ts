import {
  BoxGeometry,
  Group,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  type Quaternion,
} from "three";
import { floorSeats, WALL_H, type WorkshopLayout } from "../scene/layout";
import { LOOKOUT_WALL_H, type LookoutLayout, SLAB_H } from "../scene/lookout";
import type { Scene } from "../scene/scene-model";
import { type StoreyFocus, type StoreyId, storeyOf } from "../scene/storeys";
import { sceneEvents } from "../scene/transitions";
import type { Box3D } from "./camera";
import { Capsules } from "./capsules";
import type { Conveyor } from "./conveyor";
import { Crew } from "./crew";
import { occupiedSeats } from "./desk-props";
import { WorkshopDisplay } from "./display";
import { figureStatus, tipColour } from "./figure-look";
import type { FigureFrame } from "./frames";
import { APRON, PLINTH_Y } from "./grounds";
import { clear, Kit, Pool } from "./kit";
import { dimTree, Lights } from "./lights";
import { buildChute, buildLookout, lookoutKey } from "./lookout";
import { FloorMotion } from "./motion";
import type { FloorPalette } from "./palette";
import { bayCrateSpots, buildProps, propsKey } from "./props";
import { seatFrames } from "./seat-frames";
import { lampLevels, lookoutLamps, StationLights, workshopLamps } from "./station-lights";
import { type StoreyPose, StoreyRig } from "./storey-rig";
import { buildWorkshop } from "./workshop";

/**
 * Everything Floor mode shows (#420, #476): the Workshop (its hall and live props), in a dark
 * factory the Lookout storey above it with the filing chute between them, the crew, and the
 * moments they act out. It rebuilds only what changed, and each frame places the crew, slides a
 * storey aside when the other is focused (its figures replaced by windows lit in their status
 * colours), and drops capsules down the chute while the scout files.
 */

export interface WorldContent {
  layout: WorkshopLayout;
  scene: Scene;
  palette: FloorPalette;
  /** The Lookout, in a dark factory. */
  lookout: LookoutLayout | null;
}

const WINDOW_GAP = 0.34;
/** The stations' lamps while the factory is stopped. */
const STOPPED_LAMPS = 0.25;

export class FloorWorld {
  readonly root = new Group();
  readonly lights = new Lights();
  readonly crew = new Crew();
  private readonly workshop = new Group();
  private readonly hall = new Group();
  private readonly props = new Group();
  private readonly lookoutRoot = new Group();
  private readonly lookout = new Group();
  private readonly chute = new Group();
  private hallKit = new Kit();
  private propsKit = new Kit();
  private lookoutKit = new Kit();
  private chuteKit = new Kit();
  private readonly shared = new Kit();
  readonly display = new WorkshopDisplay(this.shared);
  private retired: Kit[] = [];
  private readonly unit = this.shared.own(new BoxGeometry(1, 1, 1));
  private readonly windowGeo = this.shared.own(new PlaneGeometry(0.2, 0.15));
  private readonly windowMat = this.shared.own(new MeshBasicMaterial());
  private readonly windows: Record<StoreyId, Pool>;
  private readonly capsules = new Capsules(this.root, this.shared);
  private keys = { hall: "", props: "", lookout: "" };
  private content: WorldContent | null = null;
  private prevScene: Scene | null = null;
  readonly motion = new FloorMotion();
  readonly storeys = new StoreyRig();
  private readonly lamps: Record<StoreyId, StationLights> = {
    workshop: new StationLights(this.workshop),
    lookout: new StationLights(this.lookoutRoot),
  };
  private conveyor: Conveyor | null = null;
  private lastDraw = 0;
  private shipping = 0;
  private lit: Record<StoreyId, number> = { workshop: 1, lookout: 1 };
  /** Figures drawn this frame. */
  frames: FigureFrame[] = [];

  constructor() {
    this.workshop.add(this.hall, this.props, this.display.group);
    this.lookoutRoot.add(this.lookout);
    this.root.add(
      this.lights.hemi,
      this.lights.rim,
      this.lights.sun,
      this.lights.sun.target,
      this.workshop,
      this.lookoutRoot,
      this.chute,
      this.crew.group,
    );
    this.windows = {
      workshop: new Pool(this.workshop, this.windowGeo, this.windowMat, { colours: true }),
      lookout: new Pool(this.lookoutRoot, this.windowGeo, this.windowMat, { colours: true }),
    };
  }

  /** What stands and casts a shadow: both storeys. */
  private standing(): Box3D[] {
    const { layout, lookout: l } = this.content as WorldContent;
    const out: Box3D[] = [{ ...layout.bounds, y0: 0, y1: WALL_H }];
    if (l) out.push({ ...l.bounds, y0: l.y - SLAB_H, y1: l.y + LOOKOUT_WALL_H });
    return out;
  }

  /** The boxes the camera frames for a focus: one storey, or both. */
  boxes(focus: StoreyFocus): Box3D[] {
    const c = this.content;
    if (!c) return [];
    const { x0, x1, z0, z1 } = c.layout.bounds;
    const out: Box3D[] = [];
    if (focus !== "lookout" || !c.lookout) {
      out.push({ x0, x1, y0: 0, y1: WALL_H, z0, z1 });
      // The plinth it stands on, with a little less than its full reach.
      const front = z1 + APRON.front;
      out.push({ x0: x0 - APRON.left, x1: x1 + APRON.right, y0: PLINTH_Y, y1: 0, z0, z1: front });
    }
    const l = c.lookout;
    if (l && focus !== "workshop")
      out.push({ ...l.bounds, y0: l.y - SLAB_H, y1: l.y + LOOKOUT_WALL_H });
    return out;
  }

  /** The middle of the crew a focus shows, waiting ones first: a phone's first view. */
  crewCentre(focus: StoreyFocus): { x: number; y: number; z: number } | null {
    const c = this.content;
    if (!c) return null;
    const crew = seatFrames(c.scene, c.layout, c.lookout).filter((f) =>
      focus === "lookout" ? storeyOf(f.agent) === "lookout" : storeyOf(f.agent) === "workshop",
    );
    const waiting = crew.filter((f) => f.status === "approval" || f.status === "failed");
    const of = waiting.length > 0 ? waiting : crew;
    if (of.length === 0) return null;
    const mean = (k: "x" | "y" | "z") => of.reduce((n, f) => n + f[k], 0) / of.length;
    return { x: mean("x"), y: mean("y"), z: mean("z") };
  }

  /**
   * Shows `content`, rebuilding only what changed. `still`: no moments between the last scene and
   * this one, with reduced motion or while nobody can see them.
   */
  update(content: WorldContent, t: number, still: boolean): void {
    const { layout, scene, palette, lookout } = content;
    this.content = content;
    this.display.place(layout, lookout?.bounds.x1 ?? 0);
    const hallKey = JSON.stringify([
      layout.bounds,
      layout.zones,
      floorSeats(layout).length,
      palette,
    ]);
    if (hallKey !== this.keys.hall) {
      this.keys.hall = hallKey;

      this.retire(this.hall, this.hallKit);
      this.hallKit = new Kit();
      const { group, conveyor } = buildWorkshop(layout, palette, this.hallKit);
      this.hall.add(group);
      this.conveyor = conveyor;
      this.crew.setPalette(palette);
      this.lit.workshop = -1;
    }
    this.lights.set(this.standing(), palette, scene.stopped);
    const levels = lampLevels(scene, lookout);
    this.lamps.workshop.place(workshopLamps(layout), { z: layout.bounds.z0, h: WALL_H });
    this.lamps.lookout.place(lookout ? lookoutLamps(lookout) : [], {
      z: lookout?.bounds.z0 ?? 0,
      h: LOOKOUT_WALL_H,
    });
    for (const lamps of Object.values(this.lamps)) lamps.aim(levels);
    this.windowMat.color.set(0xffffff);

    // The Lookout: its pods lit for the areas whose reviewer works this round.
    const litPods = new Set(
      scene.agents
        .filter(
          (a) =>
            a.role === "area" && a.area && ["working", "thinking", "approval"].includes(a.status),
        )
        .map((a) => a.area as string),
    );
    const lk = lookout ? lookoutKey(lookout, litPods, palette) : "";
    if (lk !== this.keys.lookout) {
      this.keys.lookout = lk;
      this.retire(this.lookout, this.lookoutKit);
      this.retire(this.chute, this.chuteKit);
      this.lookoutKit = new Kit();
      this.chuteKit = new Kit();
      if (lookout) {
        this.lookout.add(buildLookout(lookout, litPods, palette, this.lookoutKit, this.unit));
        this.chute.add(buildChute(lookout, palette, this.chuteKit, this.unit));
      }
      this.lit.lookout = -1;
    }

    // The moments between the last scene and this one: none on the first, none while the factory
    // is stopped (everyone stands still at their post).
    if (still || scene.stopped) this.motion.reset();
    else this.motion.play(scene, layout, sceneEvents(this.prevScene, scene), t);
    // Capsules drop for issues the scout filed into intake.
    if (this.prevScene && scene.scout?.filing && !still) {
      const had = new Set(this.prevScene.tickets.ids);
      const added = scene.tickets.ids.filter((id) => !had.has(id)).length;
      this.capsules.drop(added, t);
    }
    this.prevScene = scene;
    this.rebuildProps(t);
  }

  /** The live props, when what they show changed. The dock's count waits for crates to leave. */
  private rebuildProps(t: number): void {
    const c = this.content;
    if (!c) return;
    const inFlight = this.motion.shipsInFlight(t);
    this.shipping = inFlight;
    const scene = { ...c.scene, shipped: Math.max(0, c.scene.shipped - inFlight) };
    this.display.tell({ merged: scene.shipped, ...scene.board }, c.palette);
    const occupied = occupiedSeats(scene);
    const key = propsKey(scene, c.layout, c.palette, occupied);
    if (key === this.keys.props) return;
    this.keys.props = key;
    this.retire(this.props, this.propsKit);
    this.propsKit = new Kit();
    this.props.add(buildProps(scene, c.layout, c.palette, this.propsKit, this.unit, occupied));
    this.lit.workshop = -1;
  }

  /** Whether loops, walks, moments, capsules or a storey's slide want frames at `t`. */
  animating(t: number, reduced: boolean): boolean {
    const scene = this.content?.scene;
    if (!scene) return false;
    return (
      this.display.light.settling ||
      this.lamps.workshop.settling ||
      this.lamps.lookout.settling ||
      this.motion.busy(t) ||
      this.storeys.moving(t) ||
      this.capsules.falling(t) ||
      (Boolean(scene.scout?.filing) && !reduced && !scene.stopped) ||
      this.crew.animating(this.frames, { reduced, still: scene.stopped })
    );
  }

  /** Places everything for the frame at `t`. */
  draw(t: number, reduced: boolean, selected: string | null, view: Quaternion): void {
    const c = this.content;
    if (!c) return;
    const poses = this.storeys.pose(t);
    this.place(poses);
    const still = reduced || c.scene.stopped;
    this.display.light.update(t, c.palette.dark, reduced, c.scene.stopped);
    const all = still
      ? seatFrames(c.scene, c.layout, c.lookout)
      : this.motion.frames(c.scene, c.layout, t, c.lookout);
    // A storey aside shows its crew as lit windows instead of figures.
    this.frames = all
      .filter((f) => poses[storeyOf(f.agent)].crew)
      .map((f) => {
        const o = poses[storeyOf(f.agent)].offset;
        return o.x || o.y || o.z ? { ...f, x: f.x + o.x, y: f.y + o.y, z: f.z + o.z } : f;
      });
    this.crew.draw(this.frames, {
      t,
      reduced,
      still: c.scene.stopped,
      selected,
      crates: this.motion.crates(t),
      view,
      lamp: (f) => this.lamps[storeyOf(f.agent)].at(f.x),
    });
    for (const id of ["workshop", "lookout"] as const) {
      const dim = poses[id].light * (c.scene.stopped ? STOPPED_LAMPS : 1);
      this.lamps[id].draw(t, c.palette, dim, reduced);
    }
    const ships = this.motion.shipsInFlight(t);
    this.conveyor?.run(Math.min(0.1, t - this.lastDraw), ships > 0);
    this.lastDraw = t;
    this.drawWindows(c, poses);
    const filing = Boolean(c.scene.scout?.filing) && !still;
    const whole = this.chute.visible && poses.lookout.crew && poses.workshop.crew;
    this.capsules.draw(t, whole ? (c.lookout?.chute ?? null) : null, filing, c.palette);
    if (ships !== this.shipping) this.rebuildProps(t);
  }

  /** Moves and dims the storeys for their poses. */
  private place(poses: Record<StoreyId, StoreyPose>): void {
    const l = this.content?.lookout;
    const w = poses.workshop;
    this.display.group.visible = w.crew;
    this.workshop.position.set(w.offset.x, w.offset.y, w.offset.z);
    const k = poses.lookout;
    this.lookoutRoot.position.set(k.offset.x, (l?.y ?? 0) + k.offset.y, k.offset.z);
    // The chute joins the storeys only while both stand in place.
    this.chute.visible = Boolean(l) && w.light === 1 && k.light === 1;
    for (const id of ["workshop", "lookout"] as const) {
      if (this.lit[id] === poses[id].light) continue;
      this.lit[id] = poses[id].light;
      // The windows stay as they are: they light up while their storey is aside.
      if (id === "workshop") {
        dimTree(this.hall, poses[id].light);
        dimTree(this.props, poses[id].light);
      } else dimTree(this.lookout, poses[id].light);
    }
  }

  /** While a storey is aside, a window per agent on its back wall, lit in its status colour. */
  private drawWindows(c: WorldContent, poses: Record<StoreyId, StoreyPose>): void {
    for (const id of ["workshop", "lookout"] as const) {
      const pool = this.windows[id];
      pool.begin();
      const box = id === "workshop" ? c.layout.bounds : c.lookout?.bounds;
      if (box && !poses[id].crew) {
        const y = id === "workshop" ? WALL_H - 0.3 : LOOKOUT_WALL_H - 0.22;
        const agents = c.scene.agents.filter((a) => storeyOf(a) === id);
        agents.forEach((a, i) => {
          const x = box.x0 + 0.5 + i * WINDOW_GAP;
          if (x > box.x1 - 0.3) return;
          pool.push(
            new Matrix4().makeTranslation(x, y, box.z0 + 0.012),
            tipColour(figureStatus(a)),
          );
        });
      }
      pool.end();
    }
  }

  /** The repair bay's crates as targets keyed `bay:<kind>`; none while the Workshop is aside. */
  crateTargets(): { key: string; x: number; y: number; z: number }[] {
    const c = this.content;
    if (!c || this.storeys.current === "lookout") return [];
    const o = this.workshop.position;
    const spots = bayCrateSpots(c.layout, c.scene.bay.length);
    return c.scene.bay.slice(0, spots.length).map((crate, i) => {
      const at = spots[i] as { x: number; z: number };
      return { key: `bay:${crate.kind}`, x: at.x + o.x, y: o.y, z: at.z + o.z };
    });
  }

  /**
   * Takes a rebuilt part's old meshes off the scene, freeing their GPU resources only after the
   * next frame has drawn the new ones: their shaders stay compiled, so a rebuild doesn't stall.
   * One that was never drawn has none and goes at once: a hidden tab rebuilds without drawing.
   */
  private retire(group: Group, kit: Kit): void {
    group.clear();
    if (kit.drawn) this.retired.push(kit);
    else kit.dispose();
  }

  /** Frees what rebuilt parts used to hold; call after a frame is drawn. */
  flushRetired(): void {
    for (const kit of this.retired.splice(0)) kit.dispose();
    for (const kit of [this.hallKit, this.propsKit, this.lookoutKit, this.chuteKit]) {
      kit.drawn = true;
    }
  }

  dispose(): void {
    this.flushRetired();
    clear(this.hall, this.hallKit);
    clear(this.props, this.propsKit);
    clear(this.lookout, this.lookoutKit);
    clear(this.chute, this.chuteKit);
    this.windows.workshop.dispose();
    this.windows.lookout.dispose();
    this.capsules.dispose();
    for (const lamps of Object.values(this.lamps)) lamps.dispose();
    this.crew.dispose();
    this.shared.dispose();
    this.lights.dispose();
  }
}
