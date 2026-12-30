import type { DenEngine, DenWork, WorkState } from "../../../model/engine";
import {
  type BackgroundStar,
  backgroundStars,
  dust,
  type Home,
  type Speck,
  village,
} from "./backdrop";
import { type Day, dayFrom, minuteOf } from "./day";
import { moves } from "./journey";
import { assignLanes, fineness, keepApart } from "./lanes";
import { fromPole, type Layout, layoutFor, toPole } from "./layout";
import { mix, type Point, smooth, TAU } from "./math";
import { isOver, type Piece, piecesOf } from "./pieces";
import type { Closed } from "./trails";
import { newView } from "./view";

/** How one arc looks right now, beyond what happened to it: everything here is a passing change. */
export interface ArcLook {
  /** Its row in the shader's table. */
  slot: number;
  /** Its radius as drawn; it eases towards its lane. Null until it has one. */
  radius: number | null;
  /** How far round its star is drawn; it glides to where its journey has brought it. */
  head: number | null;
  /** 1 normal, less while another arc is looked at. */
  dim: number;
  /** 0 in the colour of what it is, 1 cooled to silver. */
  cooled: number;
  /** The minute a light running along the arc has reached; -1 for none. */
  pulse: number;
  /** How much brighter than usual, 1 normal. */
  boost: number;
  /** How much of a sentence has gathered into it, 0..1. */
  born: number;
  /** 0 in the sky, 1 hanging by its question. */
  down: number;
  /** On its way to its place in the sky from where it was found, 0..1. */
  flight: number;
  flightFrom: Point | null;
  /** The last tool call, which makes the star scintillate. */
  twinkle: { at: number; weight: number } | null;
  /** Its last places while it moves by itself. */
  tail: Point[];
}

/** A star nearer than this to its place, in minutes of the turn, is simply there: a pixel or so. */
const THERE = 0.6;

/** Below the first number each arc keeps a calm lane; above the second they share the whole sky. */
const CROWD = [10, 24] as const;

/** What the sky shows and where everything in it is. Events change it; the drawing reads it. */
export class SkyState {
  readonly view = newView();
  readonly looks = new Map<string, ArcLook>();
  day: Day;
  layout: Layout = layoutFor(1, 1);
  stars: BackgroundStar[] = [];
  homes: Home[] = [];
  specks: Speck[] = [];
  pieces: Piece[] = [];
  /** 0: a valley with people in it, 1: nobody there. Between them the lights go out one by one. */
  site = 1;
  /** Whether the last people are leaving right now. */
  leaving = false;
  /** The hut's window while somebody talks here, and while something needs an answer. */
  talking = 0;
  called = 0;
  /** Where what needs you hangs, and the work whose question is on screen. */
  hang: Point | null = null;
  asking: string | null = null;
  /** When the factory stopped (a minute of the day), while it stands still. */
  heldAt: number | null = null;
  /** Stops seen since this page opened. */
  closed: Closed[] = [];
  /** The shutter is on its way down: held work still looks as it did. */
  closing = false;
  /** Yesterday's plate is being taken out: the picture no longer follows the day. */
  frozen = false;
  /** While the day exposes itself in the opening. */
  opening = false;
  private lanes = new Map<string, number>();

  constructor(readonly engine: DenEngine) {
    this.day = dayFrom(engine.state.dayStart);
    this.settle();
  }

  /** Forgets every passing change and shows what is true now. */
  settle(): void {
    const { state } = this.engine;
    this.day = dayFrom(state.dayStart);
    this.looks.clear();
    this.lanes.clear();
    this.closed = [];
    this.closing = false;
    this.frozen = false;
    this.leaving = false;
    this.site = state.factory === "dark" ? 1 : 0;
    this.called = this.waiting().length > 0 ? 1 : 0;
    const held = state.works.filter((work) => work.state === "halted");
    const since = Math.max(0, ...held.map((work) => work.trail.at(-1)?.from ?? 0));
    this.heldAt = state.stopped ? this.minute(since || state.now) : null;
    Object.assign(this.view, {
      now: this.clock(),
      dayMinutes: this.day.minutes,
      print: state.stopped ? 1 : 0,
      shutter: 0,
      flash: 0,
      open: 1,
      rush: 0,
      quiet: 1,
    });
  }

  resize(width: number, height: number): void {
    this.layout = layoutFor(width, height);
    this.stars = backgroundStars(this.layout);
    this.homes = village(this.layout);
    this.specks = dust(this.layout);
    this.lanes.clear();
    for (const look of this.looks.values()) look.radius = null;
  }

  // ---- time ----------------------------------------------------------------------------------

  minute = (at: number) => minuteOf(this.day, at);
  clock = () => this.minute(this.engine.now());
  /** One day is one turn. */
  angle = (minute: number) => (minute / this.day.minutes) * TAU;

  // ---- the work ------------------------------------------------------------------------------

  /** Reads today's work again and gives new arcs their lanes. */
  gather(): void {
    this.pieces = piecesOf(this.engine.state, this.day, this.heldAt);
    const inFlight = this.pieces.filter((piece) => !isOver(piece.work)).length;
    this.lanes = assignLanes({
      pieces: this.pieces,
      layout: this.layout,
      dayMinutes: this.day.minutes,
      kept: this.lanes,
      now: this.opening ? this.clock() : this.view.now,
      crowd: smooth(inFlight, ...CROWD),
    });
    for (const piece of this.pieces) {
      const look = this.lookOf(piece.work);
      look.radius ??= this.lanes.get(piece.id) ?? this.layout.firstLane;
    }
  }

  /** Keeps living arcs apart where their stars stand side by side. True while one moves over. */
  spread(seconds: number, atOnce: boolean): boolean {
    const living = this.pieces
      .filter((piece) => !isOver(piece.work))
      .map((piece) => ({
        id: piece.id,
        radius: this.lanes.get(piece.id) ?? this.layout.firstLane,
        angle: this.angle(this.headMinute(piece)),
        goal: this.angle(piece.journey.goal),
      }));
    const minute = this.opening ? this.clock() : this.view.now;
    this.view.fine = fineness(keepApart(living, this.layout, this.angle(minute)), this.layout);
    let moving = false;
    for (const { id, radius } of living) {
      this.lanes.set(id, radius);
      const look = this.looks.get(id);
      if (!look) continue;
      const from = look.radius ?? radius;
      if (atOnce || Math.abs(from - radius) < 0.15) {
        look.radius = radius;
      } else {
        look.radius = mix(from, radius, Math.min(1, seconds * 5));
        moving = true;
      }
    }
    return moving;
  }

  /** Lets every star go on to where its work is by now. True while one visibly glides. */
  travel(seconds: number, atOnce: boolean): boolean {
    let gliding = false;
    for (const piece of this.pieces) {
      const look = this.looks.get(piece.id);
      if (!look) continue;
      const goal = this.goalOf(piece, this.view.now);
      const from = look.head;
      // It sets off once it is there: gathered from a sentence, or flown in from where it was found.
      if (from !== null && !atOnce && (look.born < 1 || look.flight < 1)) continue;
      if (from === null || atOnce || Math.abs(goal - from) < THERE) {
        look.head = goal;
      } else {
        look.head = mix(from, goal, 1 - Math.exp(-seconds / 0.55));
        gliding = true;
      }
    }
    return gliding;
  }

  /**
   * Where its star belongs at a minute of the day. It never goes back: while the work waits the
   * star stands where it is, until the day itself has caught up with it.
   */
  private goalOf({ id, work, journey }: Piece, minute: number): number {
    const at = journey.at(minute);
    const head = this.looks.get(id)?.head ?? null;
    if (head === null || this.opening) return at;
    if (isOver(work) || moves(work.state)) return Math.max(at, head);
    return work.state === "halted" ? head : Math.max(minute, head);
  }

  /** How many pixels the star that is furthest behind has to go by now. */
  behind(): number {
    const minute = this.clock();
    let most = 0;
    for (const piece of this.pieces) {
      const look = this.looks.get(piece.id);
      if (piece.end !== null || !look || look.head === null) continue;
      const way = this.angle(this.goalOf(piece, minute) - look.head);
      most = Math.max(most, way * (look.radius ?? 0));
    }
    return most;
  }

  lookOf(work: DenWork): ArcLook {
    const known = this.looks.get(work.id);
    if (known) return known;
    const look: ArcLook = {
      slot: this.looks.size,
      radius: null,
      head: null,
      dim: 1,
      cooled: isOver(work) ? 1 : 0,
      pulse: -1,
      boost: 1,
      born: 1,
      down: work.need ? 1 : 0,
      flight: 1,
      flightFrom: null,
      twinkle: null,
      tail: [],
    };
    this.looks.set(work.id, look);
    return look;
  }

  piece = (id: string) => this.pieces.find((piece) => piece.id === id);
  waiting = () => this.engine.state.works.filter((work) => work.need !== null);

  /** The state to draw: while the shutter closes, held work is still at what it was doing. */
  shownState(piece: Piece): WorkState {
    if (!this.closing || piece.work.state !== "halted") return piece.work.state;
    return piece.trail.findLast((stay) => stay.state !== "halted")?.state ?? "working";
  }

  // ---- places --------------------------------------------------------------------------------

  /** Its place in the sky: how far its work has come, and where it ended once it is over. */
  skyPlace(piece: Piece): Point {
    const radius = this.looks.get(piece.id)?.radius ?? this.layout.firstLane;
    return fromPole(this.layout, radius, this.angle(this.headMinute(piece)));
  }

  /** Where its star is on its arc, in minutes of the turn. */
  headMinute(piece: Piece): number {
    return this.looks.get(piece.id)?.head ?? piece.journey.at(this.view.now);
  }

  /** Whether its star still glides to where the work ended. */
  isArriving(piece: Piece): boolean {
    return this.goalOf(piece, this.view.now) - this.headMinute(piece) >= THERE;
  }

  /** Where it hangs when it needs you: side by side when there are several. */
  hangPlace(piece: Piece): Point {
    const waiting = this.waiting();
    const index = Math.max(0, waiting.indexOf(piece.work));
    const [x, y] = this.hang ?? [this.layout.poleX, this.layout.poleY];
    const spacing = Math.min(34, 200 / Math.max(1, waiting.length));
    return [x + (index - (waiting.length - 1) / 2) * spacing, y];
  }

  placeOf(piece: Piece): Point {
    const look = this.lookOf(piece.work);
    const home = this.skyPlace(piece);
    if (look.down > 0) return this.along(home, this.hangPlace(piece), look.down);
    if (look.flight < 1 && look.flightFrom) return this.along(look.flightFrom, home, look.flight);
    return home;
  }

  /** From one place to another the way everything moves here: turning around the pole. */
  along(from: Point, to: Point, u: number): Point {
    if (u <= 0) return from;
    if (u >= 1) return to;
    if (this.layout.hub === 0) return fall(from, to, u);
    const [radius0, angle0] = toPole(this.layout, ...from);
    const [radius1, angle1] = toPole(this.layout, ...to);
    const turn = ((angle1 - angle0 + TAU * 1.5) % TAU) - TAU / 2;
    const radius = mix(radius0, radius1, u) + Math.sin(Math.PI * u) * 26;
    return fromPole(this.layout, radius, angle0 + turn * u);
  }

  /** Whether a home in the valley still has its light on, 0..1. */
  lightOf(home: Home): number {
    const leaves = 0.05 + home.leaves * 0.38;
    return 1 - smooth(this.site, leaves, leaves + 0.04);
  }
}

/** Where the conversation is outside the sky, a turn would leave the view: a gentle curve down. */
function fall([x0, y0]: Point, [x1, y1]: Point, u: number): Point {
  const bendX = mix(x0, x1, 0.2) + (x0 < x1 ? -26 : 26);
  const bendY = mix(y0, y1, 0.62);
  const rest = 1 - u;
  const bend = (a: number, b: number, c: number) => rest * rest * a + 2 * rest * u * b + u * u * c;
  return [bend(x0, bendX, x1), bend(y0, bendY, y1)];
}
