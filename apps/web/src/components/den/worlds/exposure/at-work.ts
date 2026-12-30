import type { Sky } from "./sky/sky";

/**
 * The stars that an agent works on right now, each with a ring around it. The page draws them, not
 * the sky: they turn for hours, and a sky that only turns with the day can rest meanwhile.
 */
export class AtWork {
  private readonly rings = new Map<string, HTMLElement>();

  constructor(
    private readonly layer: HTMLElement,
    private readonly sky: Sky,
  ) {}

  /** Keeps them on their stars. Called after every new picture. */
  follow(): void {
    const { state } = this.sky;
    const working = state.frozen ? [] : state.pieces.filter(({ work }) => work.state === "working");
    const ids = new Set(working.map(({ id }) => id));
    for (const [id, ring] of this.rings) {
      if (ids.has(id)) continue;
      ring.remove();
      this.rings.delete(id);
    }
    const size = state.view.fine * Math.min(1, state.layout.line);
    for (const piece of working) {
      const { dim, born, flight } = state.lookOf(piece.work);
      const [x, y] = this.sky.placeOf(piece);
      const { style } = this.rings.get(piece.id) ?? this.add(piece.id);
      // On a phone and in a crowded sky they are smaller, as the stars are.
      style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${size.toFixed(2)})`;
      style.opacity = String(born < 1 || flight < 1 ? 0 : dim);
    }
  }

  private add(id: string): HTMLElement {
    const ring = document.createElement("i");
    // It comes up around its star instead of being there at once.
    ring.style.opacity = "0";
    this.layer.append(ring);
    void ring.offsetWidth;
    this.rings.set(id, ring);
    return ring;
  }
}
