import type { Rgb } from "@/lib/oklch";
import { drawBroken } from "./broken";
import type { Instrument } from "./instrument";
import { type Look, lookOf, type Meanings } from "./look";
import { type Box, clamp, lerp, smooth } from "./math";
import type { Reaching } from "./reaching";
import {
  BEAD_FLOATS,
  BEADS,
  type Picture,
  type Renderer,
  STRING_FLOATS,
  STRINGS,
  WIRE_FLOATS,
  WIRE_PIECES,
} from "./renderer";
import { EXPOSURES, LIGHTS } from "./shaders";
import { NODES, pointAt, type Space } from "./space";
import { BREATH_SECONDS, type Strand } from "./strand";
import { drawThread, type Thread, WEAVING } from "./thread";

/** A sentence that is being pulled into a string. */
export interface Weaving {
  thread: Thread;
  elapsed: number;
}
/** Where words are written over the strings, which fade behind them. */
export interface Clearings {
  words: Box;
  label: Box | null;
  /** Its middle, half its size, and the direction it is written in. */
  tag: {
    x: number;
    y: number;
    halfWidth: number;
    halfHeight: number;
    cos: number;
    sin: number;
  } | null;
}

/** How far the light along a string has come, 0..1; null while there is none. */
const breathOf = ({ breath }: Strand): number | null =>
  breath === null || breath < 0 ? null : clamp(breath / BREATH_SECONDS);

const middleOf = (box: Box, grow: number) => [
  (box.left + box.right) / 2,
  (box.top + box.bottom) / 2,
  (box.right - box.left) / 2 + grow,
  (box.bottom - box.top) / 2 + grow,
];

/** Turns the state of the instrument into one picture for the renderer. */
export class Composer {
  readonly picture: Picture;
  /** 0 while nothing is shown yet or the state was just replaced, 1 in full light. */
  veil = 1;
  /** Dims every other string while a sentence is pulled straight. */
  hush = 1;
  private readonly shapes = new Float32Array(NODES * EXPOSURES);
  private look: Look;

  constructor(
    private readonly space: Space,
    private readonly it: Instrument,
    private readonly reaching: Reaching,
    private readonly renderer: Renderer | null,
    meanings: Meanings,
    theme: "light" | "dark",
  ) {
    this.look = lookOf(theme, it.someone.value, meanings);
    this.picture = {
      look: this.look,
      strings: new Float32Array(STRINGS * STRING_FLOATS),
      stringCount: 0,
      beads: new Float32Array(BEADS * BEAD_FLOATS),
      beadCount: 0,
      wires: new Float32Array(WIRE_PIECES * WIRE_FLOATS),
      wireCount: 0,
      wireWidth: 1.5,
      lights: new Float32Array(LIGHTS * 4),
      lightColors: new Float32Array(LIGHTS * 3),
      lightCount: 0,
      clearings: new Float32Array(12),
      clearingAmounts: new Float32Array(3),
      tagTurn: [1, 0],
      lit: 1,
      calm: 1,
      veil: 1,
      flare: 0,
      edge: 1,
      glint: 1,
      lamp: [0, 0, 0],
      rim: [0, 0, 0],
      sun: [0, 0, 0],
      pool: [0, 0],
    };
  }

  setLook(theme: "light" | "dark", meanings: Meanings): void {
    this.look = lookOf(theme, clamp(this.it.someone.value), meanings);
    this.picture.look = this.look;
  }

  compose(weavings: Weaving[], clearings: Clearings): Picture {
    const { picture, it } = this;
    picture.stringCount = 0;
    picture.beadCount = 0;
    picture.wireCount = 0;
    picture.lightCount = 0;
    for (const strand of it.all()) {
      this.reaching.aim(strand);
      if (strand.broken) this.addBroken(strand);
      else this.addString(strand);
      if (strand.kind === "work" && !strand.broken) this.addBeads(strand);
    }
    for (const { thread, elapsed } of weavings)
      picture.wireCount += drawThread(
        thread,
        elapsed,
        picture.wires.subarray(picture.wireCount * WIRE_FLOATS),
        this.look,
        this.space.width,
      );
    const [first] = weavings;
    picture.wireWidth = first ? lerp(0.95, 1.85, clamp(first.elapsed / WEAVING)) : 1.5;
    this.lightEachOther();
    this.setRoom();
    this.setClearings(clearings);
    return picture;
  }

  /** The colour of what is going on with a string, and how strongly it shows. */
  private tint({ tone }: Strand): { color: Rgb; power: number } {
    const { look } = this;
    // Blue never mixes with amber or green on its way: that would look like the other meaning.
    const working = tone.working * clamp(1 - tone.asking * 2.5) * clamp(1 - tone.shipped * 2);
    const parts: [share: number, color: Rgb][] = [
      [working, look.working],
      [tone.asking, look.asking],
      [tone.shipped, look.shipped],
      [tone.failed, look.failed],
      [tone.bright, look.bright],
    ];
    const power = parts.reduce((sum, [share]) => sum + share, 0);
    if (power < 0.004) return { color: look.steel, power: 0 };
    const channel = (c: 0 | 1 | 2) =>
      parts.reduce((sum, [share, color]) => sum + share * color[c], 0) / power;
    return { color: [channel(0), channel(1), channel(2)], power: Math.min(1.5, power) };
  }

  private opacityOf(strand: Strand): number {
    // The sentence that just became a string isn't dimmed with the others.
    const own = strand.arriving ? clamp(1.4 - strand.arriving.t.value * 1.4) : 0;
    return strand.opacity * this.veil * lerp(this.hush, 1, own);
  }

  private addString(strand: Strand): void {
    const { picture, it, look } = this;
    if (picture.stringCount >= STRINGS) return;
    const moving = strand.awake && strand.row >= 0;
    if (moving) this.renderer?.setShapes(strand.row, strand.exposed(this.shapes));
    const { line, tone, bendBy } = strand;
    const { color, power } = this.tint(strand);
    const work = strand.kind === "work";
    const voice = strand.kind === "voice";
    const bent = strand.bend.value;
    const swing = strand.swing ?? strand.normal;
    const free = strand.held ? 0 : tone.bright;
    const own =
      (look.own * Math.min(1, power) + look.glow * strand.glow) *
      Math.min(1, power + strand.glow * 0.2) *
      (work || voice ? 1 : 0.55) *
      (1 + 0.5 * tone.asking + 1.6 * free);
    const voiceShine = look.ink ? 0.8 : 1.9 - 0.7 * it.someone.value;
    const shine = strand.shine * (work ? 1.5 : voice ? voiceShine : 1) + strand.hum * 0.25;
    const whole = clamp(Math.max(tone.asking, tone.shipped, free));
    const slack = strand.slack.value * this.space.measure * (strand.kind === "resting" ? 0.6 : 1);
    const shadow = work ? 1 : voice ? 0 : 0.55;
    const arriving = strand.arriving ? clamp(1.4 - strand.arriving.t.value * 1.4) : 0;
    const overWords = voice ? 1 : Math.max(arriving, bent * 0.6, tone.shipped);
    const width = strand.width * (work ? 1 + 0.5 * tone.working + 0.3 * tone.asking : 1);
    const share = breathOf(strand);
    const passing = share === null ? 0 : this.space.along(line, lerp(strand.place.value, 1, share));
    const reach =
      share === null ? 0 : this.space.along(line, lerp(strand.place.value, 1, share) + 0.05);
    picture.strings.set(
      [
        ...line.near,
        width,
        ...line.far,
        moving ? strand.row + 1 : 0,
        ...swing,
        strand.hum,
        bendBy[0] * bent,
        bendBy[1] * bent,
        bendBy[2] * bent,
        strand.bendAt,
        ...color,
        work && strand.held ? strand.bridge : 0,
        shine,
        own,
        this.opacityOf(strand),
        strand.reveal.value,
        whole,
        slack,
        shadow,
        overWords,
        passing,
        reach - passing,
        share === null ? 0 : 1.15 * Math.sin(Math.PI * share) * tone.working,
        0,
      ],
      picture.stringCount * STRING_FLOATS,
    );
    picture.stringCount++;
  }

  private addBead(x: number, y: number, radius: number, soft: number, color: Rgb, opacity: number) {
    const { picture } = this;
    if (picture.beadCount >= BEADS) return;
    picture.beads.set([x, y, radius, soft, ...color, opacity], picture.beadCount * BEAD_FLOATS);
    picture.beadCount++;
  }

  /** The bead that shows how far the work has come, and the pin at main. */
  private addBeads(strand: Strand): void {
    const { look, it } = this;
    const { tone } = strand;
    const at = it.beadOf(strand);
    strand.beadX = at.x;
    strand.beadY = at.y;
    const opacity = this.opacityOf(strand);
    if (strand.bead > 0.02) {
      const { color } = this.tint(strand);
      const lit = clamp(tone.working + tone.asking + tone.shipped);
      const mixed: Rgb = [
        lerp(look.steel[0], color[0], lit),
        lerp(look.steel[1], color[1], lit),
        lerp(look.steel[2], color[2], lit),
      ];
      const breath = breathOf(strand) ?? 1;
      const swell = 0.9 * Math.sin(Math.PI * clamp(breath * 2.5)) * tone.working;
      const size = (2.2 + 1.3 * tone.working + 2.2 * tone.asking + swell) * Math.sqrt(at.scale);
      // An agent is on it: a soft light around the bead, for as long as that is so.
      if (tone.working > 0.05)
        this.addBead(
          at.x,
          at.y,
          size * 1.5,
          size * 2.4,
          color,
          (look.ink ? 0.13 : 0.2) * (1 + swell) * tone.working * opacity * it.lit.value,
        );
      this.addBead(
        at.x,
        at.y,
        size * (0.7 + 0.3 * strand.bead),
        0.55 + Math.abs(at.scale - 1) * 0.8,
        mixed,
        strand.bead * opacity * lerp(look.ink ? 0.75 : 0.45, 1, lit) * (0.35 + 0.65 * it.lit.value),
      );
    }
    const pin = this.space.project(strand.line.far);
    const seen = opacity * strand.shine * (look.ink ? 0.7 : 0.3) * (0.3 + 0.7 * it.lit.value);
    this.addBead(pin.x, pin.y, 1.5, 0.7, look.steel, seen);
  }

  private addBroken(strand: Strand): void {
    const { picture, look, it, space } = this;
    if (picture.wireCount + 200 > WIRE_PIECES) return;
    const end = drawBroken(space, strand, it.time, picture.wires, picture.wireCount, look);
    picture.wireCount = end.count;
    strand.beadX = end.x;
    strand.beadY = end.y;
    const { asking, failed } = strand.tone;
    const lit = clamp(asking + failed);
    this.addBead(
      end.x,
      end.y,
      lerp(2.6, 4.2, lit),
      0.5,
      lit > 0.05 ? look.asking : look.steel,
      lerp(0.6, 1, lit) * strand.opacity * this.veil,
    );
  }

  private addLight(at: readonly number[], power: number, color: Rgb): void {
    const { picture, look } = this;
    if (picture.lightCount >= LIGHTS) return;
    picture.lights.set(
      [at[0] ?? 0, at[1] ?? 0, at[2] ?? 0, power * look.thrown],
      picture.lightCount * 4,
    );
    picture.lightColors.set(color, picture.lightCount * 3);
    picture.lightCount++;
  }

  /** Strings that sound, the scout's finger and whatever runs round the rim light the others. */
  private lightEachOther(): void {
    const { it, look } = this;
    const throwFrom = (strand: Strand, power: number) => {
      const at = pointAt(strand.line, clamp(strand.glowAt));
      const bent = strand.bend.value * 0.5;
      const { color, power: tinted } = this.tint(strand);
      this.addLight(
        at.map((v, i) => v + (strand.bendBy[i] as number) * bent),
        power,
        tinted > 0.05 ? color : look.bright,
      );
    };
    for (const strand of it.brightest(8)) throwFrom(strand, 0.25 + strand.glow);
    for (const strand of it.working.values()) {
      if (strand.glow > 0.02 || strand.tone.working < 0.3 || strand.broken) continue;
      strand.glowAt = strand.bridge;
      throwFrom(strand, 0.12);
    }
    for (const { angle, power } of it.scouts.lights())
      this.addLight(this.onRim(angle, 1.15, 1.25, 0.1), power, look.working);
    for (const wave of it.waves)
      for (const way of [-1, 1]) {
        const share = wave.elapsed / wave.seconds;
        // With reduced motion the light stays where it is and only fades.
        const angle = wave.angle + way * wave.reach * Math.PI * (this.space.still ? 0.4 : share);
        this.addLight(
          this.onRim(angle, 1.2, 1.35, 0.12),
          wave.power * Math.sin(Math.PI * clamp(share)),
          wave.shipped ? look.shipped : look.bright,
        );
      }
  }
  private onRim(angle: number, wide: number, high: number, deep: number) {
    const { opening, focal, opened } = this.space;
    const turned = angle - (1 - opened) * 1.25;
    return [
      opening.x + Math.cos(turned) * opening.halfWidth * wide,
      opening.y + Math.sin(turned) * opening.halfHeight * high,
      focal * deep,
    ];
  }

  /** Where the lamp stands, how much light there is, and where shadows fall. */
  private setRoom(): void {
    const { picture, it, space, look } = this;
    const { focal } = space;
    // Whoever leaves takes the lamp along.
    const away = 1 - it.someone.value;
    const c = Math.cos(it.hour - away * 1.1);
    const s = Math.sin(it.hour - away * 1.1);
    const far = 1 + away * 0.7;
    picture.lamp = [c * focal * 0.95 * far, s * focal * 0.74 * far, -focal * 0.3];
    picture.rim = [
      Math.cos(it.hour + 0.35) * focal * 1.15,
      Math.sin(it.hour + 0.35) * focal * 0.85,
      focal * 0.42,
    ];
    picture.sun = [-c * 0.13, -s * 0.13 + 0.03, 0.0042];
    const pool = space.project([picture.lamp[0] * 0.7, picture.lamp[1] * 0.7, 0]);
    picture.pool = [pool.x, pool.y];
    const lit = it.lit.value * (it.engine.state.offline ? 0.55 : 1);
    picture.calm = lit;
    picture.lit = lit * this.veil;
    picture.veil = this.veil;
    picture.flare = 1.5 * (1 - space.opened);
    // The more strings there are, the less each has to shine.
    const crowd = clamp(1.06 - it.working.size * 0.009, 0.6, 1);
    picture.edge = (0.12 + 0.88 * lit) * this.veil * crowd;
    // Resting strings only glitter while somebody speaks to you, so that work reads first.
    const speaking = clamp(Math.max(it.speaking.value, picture.flare));
    const alone = it.working.size === 0 && !it.engine.state.stopped ? 0.6 : 0;
    picture.glint = lerp(look.glint, 1, Math.max(speaking, alone));
  }

  private setClearings({ words, label, tag }: Clearings): void {
    const { clearings, clearingAmounts } = this.picture;
    clearings.set(middleOf(words, 3), 0);
    // While the strings still part there are no words to keep clear.
    clearingAmounts[0] = 0.94 * smooth((this.space.opened - 0.4) / 0.5);
    if (label) clearings.set(middleOf(label, 5), 4);
    clearingAmounts[1] = label ? 0.9 : 0;
    if (tag) {
      clearings.set([tag.x, tag.y, tag.halfWidth + 6, tag.halfHeight - 2], 8);
      this.picture.tagTurn = [tag.cos, tag.sin];
    }
    clearingAmounts[2] = tag ? 0.86 : 0;
  }
}
