import { toPole } from "./layout";
import { TAU } from "./math";
import type { Piece } from "./pieces";
import type { SkyState } from "./sky-state";

/** The work under a place, if any: the nearest arc, or a star that has come down. */
export function pickPiece(state: SkyState, x: number, y: number, slack: number): Piece | null {
  const { layout } = state;
  const [radius, angle] = toPole(layout, x, y);
  let best: Piece | null = null;
  let nearest = slack;
  for (const piece of state.pieces) {
    const own = state.looks.get(piece.id)?.radius;
    if (own === null || own === undefined) continue;
    const [headX, headY] = state.placeOf(piece);
    let distance = Math.hypot(headX - x, headY - y) - 6;
    const from = state.angle(piece.from);
    const to = state.angle(state.headMinute(piece));
    const here = angle < from - 0.3 ? angle + TAU : angle;
    const onArc = here > from - 6 / own && here < to + 6 / own;
    if (y < layout.horizon && onArc) distance = Math.min(distance, Math.abs(radius - own));
    if (distance < nearest) {
      nearest = distance;
      best = piece;
    }
  }
  return best;
}
