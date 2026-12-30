import {
  CanvasTexture,
  Float32BufferAttribute,
  LinearMipmapLinearFilter,
  PlaneGeometry,
} from "three";
import type { Solid } from "../gl/renderer";
import type { HallContext } from "./context";
import type { GreatDoor } from "./great-door";
import type { Vec3 } from "./math";
import { HALL, LAMP, PIECE, TOOLS_UP } from "./plan";
import type { Stage } from "./stage";
import type { Zone } from "./stations";
import type { Run } from "./timeline";
import type { WaitingLamps } from "./waiting-lamps";

const TEXTURE = { width: 2048, height: 1024 };
/** Letter heights and baselines as parts of the type size. */
const CAP = 0.71;
const ROW = 1.04;
const BASELINE = 0.8;
/** How far a name stays up over a station that has work in it. */
const FAINT = 0.35;

/** A box on the page, in CSS pixels. */
export interface PageBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Word {
  text: string;
  /** Arriving here lights the word for a moment. */
  station: Zone;
  /** Its corners in the hall. */
  from: Vec3;
  to: Vec3;
  ink: number;
  wanted: number;
  inks: Float32BufferAttribute[];
  run: Run | null;
}

interface Place {
  station: Zone;
  /** Letter height, where the word begins (null: centred), and the middle of its height. */
  cap: number;
  left: number | null;
  y: number;
  z: number;
  /** Cut down the middle, half on each leaf of the door. */
  leaves?: readonly [Solid, Solid];
}

/**
 * Names on the steel: Plan, Build, Review, and main on the door. Where nothing stands they are not
 * there at rest, and where work is they are faint; they come up while a person reaches or points,
 * and for a moment where work arrives. Each hangs in a
 * gap that is clear from where you stand, and is gone while something passes in front of it, so a
 * word is always whole or absent.
 */
export class Signs {
  private readonly words: Word[] = [];
  private readonly texture: CanvasTexture;
  private readonly rows = new Map<string, { y: number; width: number; size: number }>();
  /** Somebody reaches for the controls, or points at something. */
  private reached = false;
  private pointed = false;
  private readonly arrivals = new Map<Zone, Run>();
  /** Something flat over the picture that would cover a word. */
  cover: PageBox | null = null;

  constructor(
    private readonly hall: HallContext,
    private readonly parts: { stage: Stage; door: GreatDoor; lamps: WaitingLamps },
  ) {
    this.texture = this.paint();
    hall.renderer.shared.uWords.value = this.texture;
    const { centre, plan, build, review, door } = HALL;
    const [left, right] = parts.door.leaves;
    this.hang("Plan", { station: "plan", cap: 2.1, left: centre - 8.6, y: 21, z: plan + 2.64 });
    this.hang("Build", { station: "build", cap: 2.7, left: centre - 11, y: 23.1, z: build + 4.04 });
    this.hang("Review", {
      station: "review",
      cap: 1.68,
      left: centre - 8.8,
      y: 21.9,
      z: review + 9.45,
    });
    const main = { cap: 6, left: null, y: 14.4, z: door + 0.66 };
    this.hang("main", { station: "merge", ...main, leaves: [left, right] });
  }

  private paint(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = TEXTURE.width;
    canvas.height = TEXTURE.height;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#fff";
      let y = 0;
      for (const [text, size] of [
        ["Plan", 220],
        ["Build", 220],
        ["Review", 220],
        ["main", 270],
      ] as const) {
        context.font = `700 ${size}px ${this.hall.font}`;
        context.letterSpacing = `${-size * 0.025}px`;
        context.fillText(text, 6, y + size * BASELINE);
        this.rows.set(text, { y, width: context.measureText(text).width + 12, size });
        y += size * ROW + 8;
      }
    }
    const texture = new CanvasTexture(canvas);
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = 8;
    return texture;
  }

  private hang(text: string, place: Place): void {
    const row = this.rows.get(text);
    if (!row) return;
    const metres = place.cap / (row.size * CAP);
    const width = row.width * metres;
    const left = place.left ?? HALL.centre - width / 2;
    const { y, z, leaves } = place;
    const word: Word = {
      text,
      station: place.station,
      from: [left + 6 * metres, y - (BASELINE - ROW / 2) * row.size * metres, z],
      to: [left + width - 6 * metres, y + (ROW / 2 - (BASELINE - CAP)) * row.size * metres, z],
      ink: 0,
      wanted: 0,
      inks: [],
      run: null,
    };
    this.words.push(word);
    const halves = leaves
      ? [
          { from: 0, to: 0.5, leaf: leaves[0] },
          { from: 0.5, to: 1, leaf: leaves[1] },
        ]
      : [{ from: 0, to: 1, leaf: null }];
    for (const { from, to, leaf } of halves) {
      const geometry = new PlaneGeometry(width * (to - from), row.size * ROW * metres);
      const uv = geometry.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) {
        const across = row.width * (from + (to - from) * uv.getX(i));
        const down = row.y + row.size * ROW * (1 - uv.getY(i));
        uv.setXY(i, across / TEXTURE.width, 1 - down / TEXTURE.height);
      }
      const ink = new Float32BufferAttribute([0, 0, 0, 0], 1);
      geometry.setAttribute("aInk", ink);
      word.inks.push(ink);
      const x = left + (width * (from + to)) / 2;
      const solid = this.hall.renderer.add(geometry, "sign");
      solid.mesh.position.set(x, y, z);
      solid.moved();
      if (leaf) followLeaf(solid, leaf, x - HALL.centre);
    }
  }

  /** Somebody reaches for the controls (`host.awake`). */
  setReached(reached: boolean): void {
    this.reached = reached;
    this.check();
  }

  /** Somebody points into the hall. */
  setPointed(pointed: boolean): void {
    if (this.pointed === pointed) return;
    this.pointed = pointed;
    this.check();
  }

  /** Work has just come to a station: its name comes up for a moment. */
  arrived(station: Zone): void {
    const { timeline } = this.hall;
    timeline.stop(this.arrivals.get(station));
    const over = () => {
      this.arrivals.delete(station);
      this.check();
    };
    this.arrivals.set(station, timeline.after(2.6, over));
    this.check();
  }

  /** Decides which words show. `now`: without a fade. */
  check(now = false): void {
    const front = this.inFront();
    const busy = new Set<Zone>();
    for (const { zone, hidden } of this.parts.stage.pieces.values()) if (!hidden) busy.add(zone);
    for (const word of this.words) {
      const called = this.reached || this.pointed || this.arrivals.has(word.station);
      const ink = called ? 1 : busy.has(word.station) ? FAINT : 0;
      const wanted = ink && !this.isCovered(word, front) ? ink : 0;
      if (now) {
        this.hall.timeline.stop(word.run);
        word.wanted = wanted;
        this.setInk(word, wanted);
      } else if (wanted !== word.wanted) this.fade(word, wanted);
    }
  }

  private fade(word: Word, wanted: number): void {
    const { timeline } = this.hall;
    const from = word.ink;
    timeline.stop(word.run);
    word.wanted = wanted;
    const step = (k: number) => this.setInk(word, from + (wanted - from) * k);
    word.run = timeline.run(wanted ? 0.6 : 0.4, step, { delay: wanted ? 0.1 : 0 });
  }

  private setInk(word: Word, ink: number): void {
    if (word.ink === ink) return;
    word.ink = ink;
    for (const attribute of word.inks) {
      for (let i = 0; i < attribute.count; i++) attribute.setX(i, ink);
      attribute.needsUpdate = true;
    }
    this.hall.renderer.changed();
  }

  private isCovered(word: Word, front: { z: number; box: PageBox }[]): boolean {
    if (word.station === "merge" && this.parts.door.gap > 0.3) return true;
    const own = this.boxOf(word.from, word.to);
    const gap = 2;
    return front.some(
      ({ z, box }) =>
        z > word.from[2] + 2 &&
        box.left < own.right + gap &&
        box.right > own.left - gap &&
        box.top < own.bottom + gap &&
        box.bottom > own.top - gap,
    );
  }

  /** Everything that could stand in front of a word now. */
  private inFront(): { z: number; box: PageBox }[] {
    const { stage, lamps } = this.parts;
    const front: { z: number; box: PageBox }[] = [];
    const add = (from: Vec3, to: Vec3) => front.push({ z: from[2], box: this.boxOf(from, to) });
    for (const { hidden, x, y, z } of stage.pieces.values())
      if (!hidden && z > HALL.door)
        add([x - 3.3, 0.2, z + 1.4], [x + 3.3, PIECE.base + PIECE.height + y, z - 1.4]);
    for (const { track, y } of stage.forge.tools) {
      if (y > TOOLS_UP - 0.6) continue;
      const z = HALL.build + 1.5;
      add([track - 2.2, 11 + y, z], [track + 2.2, 21.6 + y, z]);
      add([track - 4.9, 6.4 + y, z], [track + 4.9, 11.8 + y, z]);
    }
    lamps.hanging.forEach((lamp, slot) => {
      const spot = this.hall.layout.front[slot];
      if (!lamp.workId || !spot) return;
      const y = LAMP.pivot - LAMP.drop;
      add([spot[0] - 1.6, y - 0.4, spot[2] + 2.3], [spot[0] + 2, y + 2, spot[2] + 2.3]);
    });
    if (this.cover) front.push({ z: 0, box: this.cover });
    return front;
  }

  /** A box in the hall as a box on the page. */
  private boxOf(from: Vec3, to: Vec3): PageBox {
    const box = { left: 1e9, right: -1e9, top: 1e9, bottom: -1e9 };
    for (const z of [from[2], to[2]])
      for (const x of [from[0], to[0]])
        for (const y of [from[1], to[1]]) {
          const at = this.hall.renderer.toPage([x, y, z]);
          if (at.metres < 1) continue;
          box.left = Math.min(box.left, at.x);
          box.right = Math.max(box.right, at.x);
          box.top = Math.min(box.top, at.y);
          box.bottom = Math.max(box.bottom, at.y);
        }
    return box;
  }

  reset(): void {
    for (const run of this.arrivals.values()) this.hall.timeline.stop(run);
    this.arrivals.clear();
    this.cover = null;
    this.check(true);
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** Half a word goes wherever its leaf of the door goes. */
function followLeaf(half: Solid, leaf: Solid, offset: number): void {
  const moveLeaf = leaf.moved;
  leaf.moved = () => {
    moveLeaf();
    half.mesh.position.x = leaf.mesh.position.x + offset;
    half.moved();
  };
}
