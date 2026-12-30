import { OrthographicCamera, Vector3 } from "three";

/**
 * Floor mode's camera (#420): orthographic, looking down 33° and turned 30° from the front, so
 * the pipeline runs across a wide screen and the crew shows its faces. A tall screen (a phone)
 * turns further, so the long hall runs down it, and zooms in to a readable size around where the
 * crew is, instead of shrinking everything to fit. Dragging pans (and coasts a little when let
 * go), the wheel or a pinch zooms.
 *
 * Every movement is one critically damped spring: it eases in and out, never overshoots, and a
 * new goal (a drag during a flight, another agent picked) takes over from the current speed
 * without a jump. With reduced motion the view is simply where it should be.
 */

const PITCH = (33 * Math.PI) / 180;
/** The view's turn on a wide screen; signs that face the viewer use it too. */
export const VIEW_YAW = (30 * Math.PI) / 180;
const TALL_YAW = (52 * Math.PI) / 180;
/** Narrower than this (width over height) counts as a tall screen. */
const TALL_ASPECT = 0.8;
export const ZOOM_MIN = 0.6;
export const ZOOM_MAX = 4;
/** However small the fit is, zooming in reaches this many CSS pixels per world unit. */
const CLOSEST_PX = 210;
/** On a tall screen the first view is at least this large. */
const TALL_HOME_PX = 33;
const DISTANCE = 60;
/** A flight zooms in to at least this many CSS pixels per world unit, so the figure reads. */
const FLIGHT_PX = 104;
/** Clear space around the fit, CSS pixels. The bottom also clears the toolbar over the scene. */
const PAD = { side: 36, top: 30, bottom: 76 };

/** How stiffly the view follows its goal: under the pointer, on the wheel, coasting, flying. */
const FOLLOW = { drag: 45, wheel: 17, coast: 8, fly: 6 } as const;
/** Letting go of a drag carries on for this long at the speed it had. */
const COAST_S = 0.16;

/** Ease in and out (cubic). */
export const easeInOut = (k: number): number => {
  const x = Math.min(1, Math.max(0, k));
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};

/** The view: its centre on screen axes (world units along right and up) and its scale, in world
 * units per viewport height. Moving all three by one curve keeps the point zoomed at in place. */
interface View {
  x: number;
  y: number;
  scale: number;
}

const AXES = ["x", "y", "scale"] as const;

/** CSS pixels covered at each side of the view. */
export interface Inset {
  left: number;
  right: number;
}

/** A box in the world: what the camera frames (a storey, with its walls). */
export interface Box3D {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

export class CameraRig {
  readonly camera = new OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.1, DISTANCE * 2);
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly back = new Vector3();
  private yaw = Number.NaN;
  private aspect = 1;
  private heightPx = 1;
  private boxes: readonly Box3D[] = [];
  private bounds = { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  private focus: { x: number; y: number; z: number } | null = null;
  private fitScale = 1;
  private goal: View = { x: 0, y: 0, scale: 1 };
  private now: View = { x: 0, y: 0, scale: 1 };
  private speed: View = { x: 0, y: 0, scale: 0 };
  private follow: number = FOLLOW.fly;
  reduced = false;
  /** CSS pixels at each side that a panel covers (the roster, the chat): the fit keeps clear. */
  inset: Inset = { left: 0, right: 0 };

  constructor() {
    this.turn(VIEW_YAW);
  }

  /** Turns the view around the vertical. */
  private turn(yaw: number): void {
    if (yaw === this.yaw) return;
    this.yaw = yaw;
    this.back.set(
      Math.cos(PITCH) * Math.sin(yaw),
      Math.sin(PITCH),
      Math.cos(PITCH) * Math.cos(yaw),
    );
    const forward = this.back.clone().negate();
    this.right.crossVectors(forward, new Vector3(0, 1, 0)).normalize();
    this.up.crossVectors(this.right, forward).normalize();
    this.measure();
  }

  /** The viewport's size in CSS pixels. */
  setViewport(width: number, height: number): void {
    this.aspect = Math.max(0.01, width / Math.max(1, height));
    this.heightPx = Math.max(1, height);
    this.camera.left = -this.aspect / 2;
    this.camera.right = this.aspect / 2;
    this.camera.top = 0.5;
    this.camera.bottom = -0.5;
    this.turn(this.tall ? TALL_YAW : VIEW_YAW);
  }

  private get tall(): boolean {
    return this.aspect < TALL_ASPECT;
  }

  /** What to frame: one storey, or both. */
  setBoxes(boxes: readonly Box3D[]): void {
    this.boxes = boxes;
    this.measure();
  }

  /** Where the crew is, for a tall screen's first view. */
  setFocus(p: { x: number; y: number; z: number } | null): void {
    this.focus = p;
  }

  /** The boxes' extent on the screen's axes. */
  private measure(): void {
    if (this.boxes.length === 0) return;
    const out = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    const p = new Vector3();
    for (const b of this.boxes)
      for (const x of [b.x0, b.x1])
        for (const y of [b.y0, b.y1])
          for (const z of [b.z0, b.z1]) {
            p.set(x, y, z);
            out.minX = Math.min(out.minX, p.dot(this.right));
            out.maxX = Math.max(out.maxX, p.dot(this.right));
            out.minY = Math.min(out.minY, p.dot(this.up));
            out.maxY = Math.max(out.maxY, p.dot(this.up));
          }
    this.bounds = out;
  }

  /** The part of the view nothing covers, in CSS pixels. */
  private open() {
    const width = this.aspect * this.heightPx;
    const { left, right } = this.inset;
    const side = Math.min(PAD.side, width * 0.05);
    return {
      width: Math.max(40, width - left - right - 2 * side),
      height: Math.max(40, this.heightPx - PAD.top - PAD.bottom),
    };
  }

  /** The view centred on a point of the screen's axes, in the part nothing covers. */
  private centred(x: number, y: number, scale: number): View {
    const unit = scale / this.heightPx;
    return {
      x: x - ((this.inset.left - this.inset.right) / 2) * unit,
      y: y - ((PAD.bottom - PAD.top) / 2) * unit,
      scale,
    };
  }

  /** Frames everything; `animate` eases there, else it jumps. */
  fit(animate: boolean): void {
    const { minX, maxX, minY, maxY } = this.bounds;
    const open = this.open();
    const px = Math.min(open.width / (maxX - minX), open.height / (maxY - minY));
    this.fitScale = this.heightPx / px;
    let view = this.centred((minX + maxX) / 2, (minY + maxY) / 2, this.fitScale);
    if (this.tall && px < TALL_HOME_PX) {
      const scale = this.heightPx / TALL_HOME_PX;
      const half = open.width / TALL_HOME_PX / 2;
      const at = this.focus ? this.onScreen(this.focus) : { x: minX + half, y: (minY + maxY) / 2 };
      const x = Math.min(maxX - half, Math.max(minX + half, at.x));
      view = this.centred(x, at.y, scale);
    }
    this.go(view, FOLLOW.fly, animate);
  }

  private onScreen(p: { x: number; y: number; z: number }) {
    const at = new Vector3(p.x, p.y, p.z);
    return { x: at.dot(this.right), y: at.dot(this.up) };
  }

  /** Flies to world point p (centred in the uncovered part of the view), zooming in a little. */
  flyTo(p: { x: number; y: number; z: number }): void {
    const scale = Math.max(
      this.heightPx / this.closest(),
      Math.min(this.goal.scale, this.heightPx / FLIGHT_PX),
    );
    const at = this.onScreen(p);
    this.go(this.clamp(this.centred(at.x, at.y, scale)), FOLLOW.fly, true);
  }

  private go(view: View, follow: number, animate: boolean): void {
    this.goal = view;
    this.follow = follow;
    if (animate && !this.reduced) return;
    this.now = { ...view };
    this.speed = { x: 0, y: 0, scale: 0 };
    this.apply();
  }

  /** CSS pixels per world unit on screen, at the current zoom. */
  pxPerUnit(): number {
    return this.heightPx / this.now.scale;
  }

  /** The largest zoom, in CSS pixels per world unit. */
  private closest(): number {
    return Math.max((this.heightPx / this.fitScale) * ZOOM_MAX, CLOSEST_PX);
  }

  /** Whether the view still moves toward its goal. */
  get moving(): boolean {
    return AXES.some((k) => this.now[k] !== this.goal[k]);
  }

  /** Pans by a pointer movement in CSS pixels. */
  pan(dxPx: number, dyPx: number): void {
    this.takeOver();
    const k = this.goal.scale / this.heightPx;
    this.goal = this.clamp({ ...this.goal, x: this.goal.x - dxPx * k, y: this.goal.y + dyPx * k });
    this.follow = FOLLOW.drag;
  }

  /** A drag was let go at this speed (CSS pixels a second): the view coasts to a stop. */
  release(vx: number, vy: number): void {
    if (this.reduced || Math.hypot(vx, vy) < 60) return;
    this.pan(vx * COAST_S, vy * COAST_S);
    this.follow = FOLLOW.coast;
  }

  /** Zooms by `factor` around a point given in CSS pixels from the viewport's centre (y down). */
  zoomAt(factor: number, ox: number, oy: number): void {
    this.takeOver();
    const scale = Math.max(
      this.heightPx / this.closest(),
      Math.min(this.fitScale / ZOOM_MIN, this.goal.scale / factor),
    );
    // Keep the point under the pointer where it is.
    const d = (this.goal.scale - scale) / this.heightPx;
    this.goal = this.clamp({ x: this.goal.x + ox * d, y: this.goal.y - oy * d, scale });
    this.follow = FOLLOW.wheel;
  }

  /** A pan or zoom during a flight starts from where the flight is now. */
  private takeOver(): void {
    if (this.follow !== FOLLOW.fly || !this.moving) return;
    this.goal = { ...this.now };
    this.speed = { x: 0, y: 0, scale: 0 };
  }

  /** Keeps the view's centre over the hall. */
  private clamp(v: View): View {
    const { minX, maxX, minY, maxY } = this.bounds;
    return {
      scale: v.scale,
      x: Math.min(maxX, Math.max(minX, v.x)),
      y: Math.min(maxY, Math.max(minY, v.y)),
    };
  }

  /** Moves toward the goal; returns whether it still moves (and wants another frame). */
  step(dt: number): boolean {
    if (!this.moving) return false;
    if (this.reduced) {
      this.go({ ...this.goal }, this.follow, false);
      return false;
    }
    const w = this.follow;
    const t = Math.max(0, dt);
    const fade = Math.exp(-w * t);
    for (const k of AXES) {
      const d = this.now[k] - this.goal[k];
      const c = this.speed[k] + w * d;
      this.now[k] = this.goal[k] + (d + c * t) * fade;
      this.speed[k] = (this.speed[k] - w * c * t) * fade;
    }
    const px = this.heightPx / this.now.scale;
    const near =
      Math.abs(this.goal.x - this.now.x) * px < 0.2 &&
      Math.abs(this.goal.y - this.now.y) * px < 0.2 &&
      Math.abs(this.goal.scale / this.now.scale - 1) < 0.0005 &&
      Math.hypot(this.speed.x, this.speed.y) * px < 4;
    if (near) {
      this.now = { ...this.goal };
      this.speed = { x: 0, y: 0, scale: 0 };
    }
    this.apply();
    return !near;
  }

  private apply(): void {
    const target = this.right
      .clone()
      .multiplyScalar(this.now.x)
      .addScaledVector(this.up, this.now.y);
    this.camera.position.copy(target).addScaledVector(this.back, DISTANCE);
    this.camera.up.copy(this.up);
    this.camera.lookAt(target);
    this.camera.zoom = 1 / this.now.scale;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }
}
