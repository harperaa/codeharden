import type { Glow } from "../gl/glows";
import { LITTLE_DOOR } from "../gl/hall-stations";
import { LAMP_SHAPE, type Lamp } from "../gl/lamp";
import { EXIT, HOUSE, HOUSE_BY_DAY, WHITE } from "./colours";
import type { HallContext } from "./context";
import { Entrance } from "./entrance";
import { ease, flicker, mix, smooth, type Vec3 } from "./math";
import { BULB_BELOW, CABLES, HALL } from "./plan";
import type { Run } from "./timeline";

const { centre, columns, door } = HALL;
const CABIN: Vec3 = [centre + columns - 2.42, 12.1, -73];

/**
 * Lamps people leave on for themselves, from the front of the hall to the back: one hangs in each
 * of the first cables, and the cabin has its own.
 */
const HOUSE_LAMPS: { at: Vec3; power: number; bulb: number; cabin?: boolean }[] = [
  { at: hanging(0), power: 420, bulb: 0.5 },
  { at: hanging(1), power: 520, bulb: 0.55 },
  { at: [centre + columns - 3.6, 12.1, -73], power: 120, bulb: 0, cabin: true },
  { at: hanging(2), power: 520, bulb: 0.55 },
  { at: hanging(3), power: 700, bulb: 0.6 },
  { at: hanging(4), power: 700, bulb: 0.65 },
  { at: hanging(5), power: 700, bulb: 0.7 },
];
function hanging(cable: 0 | 1 | 2 | 3 | 4 | 5): Vec3 {
  const { x, y, z } = CABLES[cable];
  return [x, y - BULB_BELOW, z];
}
/** What hangs has a shade: its light falls in a pool, with the dark of the hall around it. */
const SHADED = { shape: LAMP_SHAPE.cone, width: 0.55, haze: 0.2, bounce: 0.6 };
const OPEN = { haze: 0.16, bounce: 2.2 };
const LITTLE_DOOR_AT: Vec3 = [
  centre + (LITTLE_DOOR.left + LITTLE_DOOR.right) / 2,
  LITTLE_DOOR.height / 2,
  door + 0.3,
];
const BANKS = 6;
/**
 * The faint light of the place with nobody in it, and with somebody about. It stays faint then too:
 * people work by their lamps, and only the dark between those lets the agents' own light glow.
 */
const AIR = {
  ambient: { empty: [0.115, 0.147, 0.205], people: [0.12, 0.143, 0.187] },
  haze: { empty: [0.0068, 0.0094, 0.0136], people: [0.0068, 0.0086, 0.0115] },
  fog: { empty: 0.0215, people: 0.0065 },
} as const;

interface HouseLamp {
  spec: (typeof HOUSE_LAMPS)[number];
  glow: Glow;
  lamp: Lamp | null;
  level: number;
}

/** The electricity of the place: what glows when nothing works, house lights, breakers. */
export class Power {
  /** 0 with nobody in the hall (a dark factory), 1 with somebody about (a software factory). */
  private people = 0;
  /** How used to the dark your eyes are, 0..1. */
  private eyes = 1;
  private readonly house: HouseLamp[];
  private readonly exit: Glow;
  private readonly opening: Glow;
  private openingLamp: Lamp | null = null;
  private readonly entrance: Entrance;
  private roof: (Lamp | null)[] = [];
  private breakers: Run[] = [];

  constructor(private readonly hall: HallContext) {
    this.entrance = new Entrance(hall);
    const { glows } = hall.renderer;
    const [x, y, z] = LITTLE_DOOR_AT;
    // The exit lamp over the little door: the only light that is always on.
    this.exit = glows.add({ at: [x, y + 2, z + 0.05], width: 1.1, height: 0.5, colour: EXIT });
    this.opening = glows.add({ at: LITTLE_DOOR_AT, width: 1.1, height: 2.1, colour: HOUSE });
    this.house = HOUSE_LAMPS.map((spec) => {
      const [bx, by, bz] = spec.at;
      const window = { at: CABIN, width: 10, height: 1.8, sideways: true };
      const bulb = { at: [bx, by, bz] as Vec3, width: spec.bulb, round: true };
      const glow = glows.add({ colour: HOUSE, ...(spec.cabin ? window : bulb) });
      return { spec, glow, lamp: null, level: 0 };
    });
  }

  private get banks(): number[] {
    return this.hall.renderer.shared.uBanks.value;
  }

  /** How the place looks with everything as it is now. */
  reset(): void {
    const { factory, stopped, draining } = this.hall.engine.state;
    const { lamps } = this.hall.renderer;
    this.stopBreakers();
    this.banks.fill(stopped ? 0 : 1);
    if (draining) this.banks.splice(0, 2, 0.25, 0.5);
    this.exit.power = stopped ? 0 : 0.7;
    this.opening.power = 0;
    lamps.remove(this.openingLamp);
    this.openingLamp = null;
    this.entrance.reset();
    this.eyes = 1;
    const inhabited = factory === "software";
    this.setPeople(inhabited ? 1 : 0);
    for (const lamp of this.house) this.setHouse(lamp, inhabited && !stopped ? 1 : 0);
    this.tellRoom(0.5);
  }

  /** What the air of the hall should sound like now. */
  tellRoom(seconds: number): void {
    const { sound, engine } = this.hall;
    sound?.room(this.people, engine.state.stopped ? 0 : 1, seconds);
  }

  private stopBreakers(): void {
    for (const run of this.breakers) this.hall.timeline.stop(run);
    this.breakers = [];
    for (const lamp of this.roof) this.hall.renderer.lamps.remove(lamp);
    this.roof = [];
  }

  private setHouse(house: HouseLamp, level: number): void {
    const { lamps } = this.hall.renderer;
    house.level = level;
    house.glow.power = level * (house.spec.cabin ? 1.6 : 7);
    if (level > 0)
      house.lamp ??= lamps.add({
        at: house.spec.at,
        colour: house.glow.colour,
        size: 0.5,
        softness: 0.005,
        ...(house.spec.cabin ? OPEN : SHADED),
      });
    if (house.lamp) house.lamp.power = house.spec.power * level;
    if (level > 0) return;
    lamps.remove(house.lamp);
    house.lamp = null;
  }

  /** Light is pigment by day, so the lamps of the house get another colour with the theme. */
  setTheme(isDay: boolean): void {
    const colour = isDay ? HOUSE_BY_DAY : HOUSE;
    this.opening.colour = colour;
    for (const { glow, lamp } of this.house) {
      glow.colour = colour;
      if (lamp) lamp.colour = colour;
    }
  }

  private setPeople(level: number): void {
    this.people = level;
    this.air();
  }

  /** The light that comes from nowhere in particular, and how far one can see. */
  private air(): void {
    const { uAmbient, uAir, uFog } = this.hall.renderer.shared;
    const blend = ({ empty, people }: (typeof AIR)["ambient"] | (typeof AIR)["haze"]) =>
      [0, 1, 2].map((i) => mix(empty[i] ?? 0, people[i] ?? 0, this.people) * this.eyes);
    uAmbient.value.fromArray(blend(AIR.ambient));
    uAir.value.fromArray(blend(AIR.haze));
    uFog.value = mix(AIR.fog.empty, AIR.fog.people, this.people);
  }

  /** Somebody's hand on a switch: an old lamp strikes, then burns; or it is simply off. */
  private flip(house: HouseLamp, on: boolean, delay: number): void {
    const { timeline, reduced } = this.hall;
    const dead = () => on && this.hall.engine.state.stopped;
    if (reduced) {
      this.setHouse(house, on && !dead() ? 1 : 0);
      return;
    }
    const seed = house.spec.at[2];
    const strike = (k: number, seconds: number) => {
      if (k > 0.7) return smooth(0.6, 1, k);
      return flicker(seconds * 16, seed) > 0.55 ? 0.7 * k + 0.2 : 0.04;
    };
    const step = (k: number, seconds: number) => {
      const level = on ? Math.max(0.02, strike(k, seconds)) : Math.max(0.01, 1 - k);
      this.setHouse(house, dead() ? 0 : level);
    };
    const end = () => this.setHouse(house, on && !dead() ? 1 : 0);
    timeline.run(on ? 0.8 : 0.16, step, { delay, end });
    timeline.after(delay, () => {
      if (!dead()) this.hall.sound?.play("switch", { at: house.spec.at, weight: 0.4 });
    });
  }

  /**
   * The last person leaves: the lights go out behind them, one by one, to the little door at the
   * far end. The work goes on.
   */
  leave(): void {
    const { timeline, reduced, sound } = this.hall;
    if (reduced) {
      this.hall.dissolve(() => {
        for (const lamp of this.house) this.setHouse(lamp, 0);
        this.setPeople(0);
      });
      sound?.room(0, 1, 1);
      sound?.play("footdoor", { at: LITTLE_DOOR_AT, seconds: 1 });
      return;
    }
    this.house.forEach((lamp, i) => {
      this.flip(lamp, false, 0.5 + i * 0.62);
    });
    const atTheDoor = 0.5 + this.house.length * 0.62;
    const quieter = (k: number) => this.setPeople(1 - smooth(0.1, 0.95, k));
    timeline.run(atTheDoor + 1.8, quieter);
    sound?.room(0, 1, atTheDoor + 1.8);
    this.openLittleDoor(atTheDoor + 0.1);
  }

  /** Somebody comes in at the far end and puts the lights on, towards you. */
  arrive(): void {
    const { timeline, reduced, sound, engine } = this.hall;
    sound?.room(1, engine.state.stopped ? 0 : 1, 5);
    if (reduced) {
      sound?.play("footdoor", { at: LITTLE_DOOR_AT, seconds: 1 });
      this.hall.dissolve(() => {
        this.setPeople(1);
        for (const lamp of this.house) this.flip(lamp, true, 0);
      });
      return;
    }
    this.openLittleDoor(0.1);
    [...this.house].reverse().forEach((lamp, i) => {
      this.flip(lamp, true, 1.5 + i * 0.5);
    });
    timeline.run(5, (k) => this.setPeople(smooth(0.2, 1, k)));
  }

  private openLittleDoor(delay: number): void {
    const { timeline, renderer, sound } = this.hall;
    const [x, , z] = LITTLE_DOOR_AT;
    const step = (k: number) => {
      const open = smooth(0, 0.12, k) * smooth(1, 0.72, k);
      this.opening.power = open * 9;
      this.openingLamp ??= renderer.lamps.add({
        at: [x, 1.6, z + 2.1],
        colour: this.opening.colour,
        size: 0.8,
        bounce: 1.2,
        haze: 0.6,
        softness: 0.006,
      });
      if (this.openingLamp) this.openingLamp.power = open * 300;
    };
    const end = () => {
      this.opening.power = 0;
      renderer.lamps.remove(this.openingLamp);
      this.openingLamp = null;
    };
    timeline.run(2.1, step, { delay, end });
    timeline.after(delay, () => sound?.play("footdoor", { at: LITTLE_DOOR_AT, seconds: 2.1 }));
  }

  /** The roof lamps are only ever lit by the breakers, for a moment. */
  private lightRoof(): (Lamp | null)[] {
    this.stopBreakers();
    this.roof = Array.from({ length: BANKS }, (_, bank) =>
      this.hall.renderer.lamps.add({
        at: [centre, 25.2, -14 - bank * 33],
        colour: WHITE,
        size: 1.4,
        shape: LAMP_SHAPE.cone,
        width: 0.12,
        bounce: 0.7,
        haze: 0.07,
        softness: 0.01,
      }),
    );
    return this.roof;
  }

  /** The kill switch: the hall surges bright, then bank after bank drops out, towards you. */
  cut(): void {
    const { timeline, renderer, reduced, sound } = this.hall;
    sound?.room(this.people, 0, reduced ? 1 : 3);
    if (reduced) {
      this.stopBreakers();
      sound?.play("breaker", { at: [centre, 12, -8], weight: 1 });
      this.hall.dissolve(() => {
        this.banks.fill(0);
        this.exit.power = 0;
        for (const lamp of this.house) this.setHouse(lamp, 0);
      });
      return;
    }
    const roof = this.lightRoof();
    const full = 1050;
    const surge = (k: number, seconds: number) =>
      roof.forEach((lamp, bank) => {
        const lit = k > 0.55 || flicker(seconds * 40, bank) > 0.5;
        if (lamp) lamp.power = full * (k > 0.55 ? 1 : lit ? 0.75 : 0.1);
      });
    this.breakers.push(timeline.run(0.34, surge, { smooth: true }));
    sound?.play("surge", { at: [centre, 25, -60], seconds: 0.95 });
    for (let n = 0; n < BANKS; n++) {
      const bank = BANKS - 1 - n;
      const trip = () => {
        renderer.lamps.remove(roof[bank]);
        roof[bank] = null;
        this.banks[bank] = 0;
        if (n === 0) this.exit.power = 0;
        for (const lamp of this.house)
          if (lamp.level > 0 && -lamp.spec.at[2] > bank * 32 + 4) this.setHouse(lamp, 0);
        this.hall.shake(0.09);
        sound?.play("breaker", { at: [centre, 12, -8 - bank * 33], weight: (n + 1) / BANKS });
      };
      this.breakers.push(timeline.after(0.95 + n * 0.42, trip));
    }
  }

  /** And back, bank by bank, away from you. Then the lamps are not needed any more. */
  restore(): void {
    const { timeline, reduced, sound, engine } = this.hall;
    const inhabited = engine.state.factory === "software";
    sound?.room(this.people, 1, 2.5);
    if (reduced) {
      this.stopBreakers();
      sound?.play("breaker", { at: [centre, 12, -8], weight: 0.4 });
      this.hall.dissolve(() => {
        this.banks.fill(1);
        this.exit.power = 0.7;
        for (const lamp of this.house) this.setHouse(lamp, inhabited ? 1 : 0);
      });
      return;
    }
    const roof = this.lightRoof();
    const full = 620;
    roof.forEach((lamp, bank) => {
      const strike = (k: number, seconds: number) => {
        this.banks[bank] = 1;
        const lit = flicker(seconds * 22, bank + 9) > 0.55 ? 0.7 : 0.08;
        if (lamp) lamp.power = full * (k > 0.6 ? 1 : lit);
      };
      const end = () => {
        if (bank === BANKS - 1) this.exit.power = 0.7;
      };
      const delay = 0.15 + bank * 0.27;
      this.breakers.push(timeline.run(0.5, strike, { delay, smooth: true, end }));
      const at: Vec3 = [centre, 12, -8 - bank * 33];
      this.breakers.push(
        timeline.after(delay, () => sound?.play("breaker", { at, weight: 0.45 - bank * 0.05 })),
      );
    });
    const fade = (k: number) =>
      roof.forEach((lamp, bank) => {
        if (lamp) lamp.power = full * (1 - smooth(0.08 * bank, 0.55 + 0.08 * bank, k));
      });
    this.breakers.push(timeline.run(1.7, fade, { delay: 2.5, end: () => this.stopBreakers() }));
    if (inhabited)
      this.house.forEach((lamp, i) => {
        this.flip(lamp, true, 2.4 + i * 0.2);
      });
  }

  /** Nothing new will start: the near end, where work comes in, goes dark first. */
  drain(): void {
    const [first = 1, second = 1] = this.banks;
    const step = (k: number) => {
      this.banks[0] = mix(first, 0.25, ease(k));
      this.banks[1] = mix(second, 0.5, ease(k));
    };
    this.hall.timeline.run(0.9, step);
    this.hall.shake(0.05);
    this.hall.sound?.play("breaker", { at: [centre, 12, -14], weight: 0.6 });
  }

  /** You come in, and your eyes get used to the dark. */
  enter(): void {
    if (this.hall.reduced) return;
    this.entrance.open();
    const adapt = (k: number) => {
      this.eyes = smooth(0, 1, k);
      this.air();
    };
    adapt(0);
    this.hall.timeline.run(3.4, adapt, { delay: 0.7 });
  }
}
