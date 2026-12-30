import { clamp, type Point, type Vec3 } from "./math";

/**
 * The space the strings stand in. One unit is one CSS pixel on the plane of the words (z = 0);
 * z grows away from you, towards main. Every string is a straight line that touches the rim of an
 * opening (a rounded ellipse around the conversation), begins beside you and ends on the far plane.
 */

/** Points a string is solved and drawn at. */
export const NODES = 161;

/** Where a string runs: its direction round the rim, how far off the rim, and how deep. */
export interface Place {
  /** The angle of its normal: 0 right of the opening, a quarter turn below it. */
  angle: number;
  offset: number;
  depth: number;
}
/** A string as a line in space, from beside you (`near`) to main (`far`). */
export interface Line {
  near: Vec3;
  far: Vec3;
}
/** The room around the words, relative to the middle of the view. */
export interface Opening extends Point {
  halfWidth: number;
  halfHeight: number;
}
export interface Projected extends Point {
  /** How large things look at that depth: 1 on the plane of the words. */
  scale: number;
}
export interface Nearest extends Point {
  /** Signed distance from the line, along `normal`. */
  side: number;
  distance: number;
  /** Where along the string, 0 beside you and 1 at main. */
  along: number;
  normal: Point;
}

/** The opening's outline is a superellipse; its strings touch the dual one. */
const ROUNDNESS = 2.5;
const DUAL = ROUNDNESS / (ROUNDNESS - 1);
/** How far outside the view a string begins, so that its end is never seen. */
const MARGIN = 130;

export class Space {
  width = 1440;
  height = 900;
  pixelRatio = 1;
  centerX = 720;
  centerY = 450;
  /** The distance from your eye to the words. */
  focal = 900;
  /** How deep main lies. */
  farDepth = 1000;
  /** Where your head is: follows the pointer a little. */
  headX = 0;
  headY = 0;
  opening: Opening = { x: 0, y: 0, halfWidth: 400, halfHeight: 250 };
  /** 0 while the strings still cross in one point, 1 when they have parted. */
  opened = 1;
  /** With reduced motion nothing swings or slides: states change by light alone. */
  still = false;

  /** A phone, or a window as narrow as one. */
  get narrow(): boolean {
    return this.width < 700;
  }
  /** How large movements are in this window, against the size they were drawn at. */
  get measure(): number {
    return clamp(this.width / 1440, 0.55, 1.25);
  }

  resize(width: number, height: number, pixelRatio: number): void {
    this.width = width;
    this.height = height;
    this.pixelRatio = pixelRatio;
    this.centerX = width / 2;
    this.centerY = height / 2;
    this.focal = clamp(Math.max(width, height) * 0.62, 560, 1500);
    this.farDepth = this.focal * 1.15;
  }

  /** Works something out as it will be once the strings have given way: `opening` with no twist. */
  as<T>(opening: Opening, work: () => T): T {
    const before = { opening: this.opening, opened: this.opened };
    this.opening = opening;
    this.opened = 1;
    try {
      return work();
    } finally {
      this.opening = before.opening;
      this.opened = before.opened;
    }
  }

  project([x, y, z]: Vec3): Projected {
    const scale = this.focal / Math.max(1, this.focal + z);
    return {
      x: this.centerX + (x - this.headX) * scale + this.headX,
      y: this.centerY + (y - this.headY) * scale + this.headY,
      scale,
    };
  }

  /** The point at depth `z` that is seen at (x, y). */
  unproject(x: number, y: number, z: number): Vec3 {
    const scale = this.focal / (this.focal + z);
    return [
      (x - this.centerX - this.headX) / scale + this.headX,
      (y - this.centerY - this.headY) / scale + this.headY,
      z,
    ];
  }

  /** How far from the middle of the opening a line with this normal touches its rim. */
  private rim(nx: number, ny: number): number {
    const { halfWidth, halfHeight } = this.opening;
    const x = (halfWidth * Math.abs(nx)) ** DUAL;
    const y = (halfHeight * Math.abs(ny)) ** DUAL;
    return (x + y) ** (1 / DUAL);
  }

  /** Both ends of a string from its place, and the direction it can swing in. */
  layOut(place: Place): Line & { normal: Vec3 } {
    // The strings part with a twist, like the blades of an iris.
    const angle = place.angle - (1 - this.opened) * 1.25;
    const nx = Math.cos(angle);
    const ny = Math.sin(angle);
    const reach = (this.rim(nx, ny) + place.offset) * this.opened;
    const x = this.opening.x + nx * reach;
    const y = this.opening.y + ny * reach;
    const depth = this.focal + place.depth;
    // Towards you it leaves the view somewhere: find the first edge it crosses.
    let back = -0.9 * depth;
    const edges: [edge: number, at: number, direction: number][] = [
      [-MARGIN - this.centerX, x, -ny],
      [this.width + MARGIN - this.centerX, x, -ny],
      [-MARGIN - this.centerY, y, nx],
      [this.height + MARGIN - this.centerY, y, nx],
    ];
    for (const [edge, at, direction] of edges) {
      const t = (edge * depth - at * this.focal) / (direction * this.focal - edge);
      if (t < 0 && t > back && depth + t > 0) back = t;
    }
    const ahead = this.farDepth - place.depth;
    return {
      near: [x - ny * back, y + nx * back, place.depth + back],
      far: [x - ny * ahead, y + nx * ahead, this.farDepth],
      normal: [nx, ny, 0],
    };
  }

  /** A share of the line as seen on screen, as a share of its real length. */
  private unforeshorten(line: Line, share: number): number {
    const near = this.focal + line.near[2];
    const far = this.focal + line.far[2];
    return (share * near) / (far - share * (far - near));
  }

  /** Where along the string a share of what is visible of it lies. */
  along(line: Line, share: number): number {
    const a = this.project(line.near);
    const b = this.project(line.far);
    const margin = Math.min(26, this.width * 0.05);
    let from = 0;
    let to = 1;
    const cut = (start: number, end: number, low: number, high: number) => {
      const length = end - start;
      if (Math.abs(length) < 1e-6) return;
      const u = (low - start) / length;
      const v = (high - start) / length;
      from = Math.max(from, Math.min(u, v));
      to = Math.min(to, Math.max(u, v));
    };
    cut(a.x, b.x, margin, this.width - margin);
    cut(a.y, b.y, margin, this.height - margin);
    if (to <= from) {
      from = 0;
      to = 1;
    }
    return this.unforeshorten(line, from + (to - from) * share);
  }

  /** The share of the line on screen at a share of its real length: the other way round. */
  foreshorten(line: Line, along: number): number {
    const near = this.focal + line.near[2];
    const far = this.focal + line.far[2];
    return (along * far) / (near + (far - near) * along);
  }

  nearest(line: Line, x: number, y: number): Nearest {
    const a = this.project(line.near);
    const b = this.project(line.far);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const share = clamp(((x - a.x) * dx + (y - a.y) * dy) / length ** 2);
    const px = a.x + dx * share;
    const py = a.y + dy * share;
    return {
      x: px,
      y: py,
      side: ((x - a.x) * -dy + (y - a.y) * dx) / length,
      distance: Math.hypot(x - px, y - py),
      along: this.unforeshorten(line, share),
      normal: { x: -dy / length, y: dx / length },
    };
  }
}

/** A point of a line in space. */
export const pointAt = ({ near, far }: Line, along: number): Vec3 => [
  near[0] + (far[0] - near[0]) * along,
  near[1] + (far[1] - near[1]) * along,
  near[2] + (far[2] - near[2]) * along,
];
