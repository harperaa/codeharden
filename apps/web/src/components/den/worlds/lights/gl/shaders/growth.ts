import { PIECE } from "../../scene/plan";
import { COMMON, FLAG } from "./common";
import { MATERIALS, METAL, OUTPUT, PIXEL } from "./surface";

/** The block grows in this many layers, each filled from its middle outwards. */
export const LAYERS = 16;
/** How hot the block still is when it has set. */
export const WARM = 0.8;
/** A layer needs a moment to fuse; without this the edge of the last would never be done. */
export const FUSE = 0.35;
/** The corners the raw block has always had cut off, in metres: see `onRawBlock`. */
const CUT = "vec2(.343, .377)";
const HALF = [PIECE.width / 2, PIECE.height / 2, PIECE.rawDepth / 2].map((n) => n.toFixed(3));

/**
 * The block while it is being built. `position` is a point on a cube from -1 to 1. It stands as
 * high as the share of grains that have settled, by the same rule that gave each grain its home
 * (`homeOf` in scene/grains.ts), so there is never more of it than has arrived.
 */
const GROWTH = /* glsl */ `
in vec3 position;
uniform vec4 uBlockAt; // where its carriage stands, and its turn
uniform vec4 uGrowth;  // share settled 0..1, how far it has set 0..1, heat, seconds since it closed
uniform float uBlockSeed;

const vec3 HALF = vec3(${HALF.join(", ")});
const float LAYER = 2. * ${HALF[1]} / ${LAYERS}.;

float heightAt(vec2 at) {
  float out_ = max(abs(at.x), abs(at.y));
  float filled = uGrowth.x * (${LAYERS}. + ${FUSE}) - out_ * out_ + 1.;
  float layers = floor(filled) - 1. + smoothstep(0., ${FUSE}, fract(filled));
  return LAYER * clamp(layers, 0., ${LAYERS}.);
}

struct Grown { vec3 place, inBlock; float top; };
Grown grownAt() {
  Grown g;
  g.top = heightAt(position.xz);
  vec3 p = vec3(position.x * HALF.x, (position.y * .5 + .5) * g.top, position.z * HALF.z);
  // The four long corners it has always had cut.
  vec2 fromMiddle = vec2(p.x, p.y - HALF.y);
  vec2 past = (abs(fromMiddle) - (HALF.xy - ${CUT})) / ${CUT};
  float over = past.x + past.y;
  if (past.x > 0. && past.y > 0. && over > 1.) {
    fromMiddle = sign(fromMiddle) * (HALF.xy - ${CUT} + past / over * ${CUT});
    p.xy = vec2(fromMiddle.x, fromMiddle.y + HALF.y);
  }
  p.y += ${PIECE.base.toFixed(2)};
  g.inBlock = p;
  float s = sin(uBlockAt.w), c = cos(uBlockAt.w);
  g.place = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x) + uBlockAt.xyz;
  return g;
}
`;

export const GROWTH_VERTEX = `precision highp float;${GROWTH}
uniform mat4 viewMatrix, projectionMatrix, uMirror;
out vec3 vPlace, vInBlock;
out float vTop;
void main() {
  Grown g = grownAt();
  vPlace = g.place;
  vInBlock = g.inBlock;
  vTop = g.top;
  gl_Position = projectionMatrix * viewMatrix * uMirror * vec4(g.place, 1.);
}`;

export const GROWTH_FRAGMENT = `${COMMON}${MATERIALS}${METAL}${OUTPUT}
in vec3 vPlace, vInBlock;
in float vTop;
uniform vec3 uEye;
uniform vec4 uGrowth;
uniform float uBlockSeed;
void main() {
  float up = vInBlock.y - ${PIECE.base.toFixed(2)}, below = max(0., vTop - up), since = uGrowth.w;
  float growing = since < 0. ? 1. : 1. - smoothstep(0., .3, since);
  // Grains about as big as those in the air, so the edge is made of them.
  vec4 fine = texture(uNoise, vInBlock.xy * .27 + vInBlock.z * .31 + uBlockSeed);
  float grain = smoothstep(.25, .8, fine.g);
  if (below < growing * (.05 + .42 * grain) && uGrowth.x < 1.) discard;
  // It sets from the bottom up.
  float high = up / ${PIECE.height.toFixed(2)};
  float set = smoothstep(high * .5, high * .5 + .5, uGrowth.y);

  vec3 N = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
  if (dot(N, uEye - vPlace) < 0.) N = -N;
  vec3 T = normalize(abs(N.y) > .7 ? vec3(1., 0., 0.) : cross(vec3(0., 1., 0.), N));
  Surface s = surfaceOf(5, vPlace, N, T, vec4(0., 0., 9., 9.), ${PIXEL});
  workMetal(s, vInBlock + uBlockSeed * 37., N, T, 1.);

  // Separate grains at the edge, a grainy glow below them, a solid face below that.
  float edge = exp(-below / .28) * growing, coat = exp(-below / 1.1);
  float loose = mix(mix(.95, s.vein, .6), .3 + .7 * grain, coat);
  // One soft pulse runs down through it when the last grain closes it.
  float front = ${PIECE.height.toFixed(2)} - since * 11.5;
  float pulse = since < 0. ? 0. : exp(-pow((up - front) / .9, 2.)) * .3;
  s.vein = mix(loose, s.vein, set);
  s.white = edge * grain * .9 + pulse * (.6 + .4 * grain);
  s.flag = ${FLAG.heated}.;
  // What came first is already a shade cooler; none of it ever gets hotter again.
  float heat = max(${WARM.toFixed(2)}, uGrowth.z * mix(.82, 1., coat * growing));
  write(s, min(.99, heat));
}`;

export const GROWTH_DISTANCE_VERTEX = `precision highp float;${GROWTH}
uniform mat4 viewMatrix, projectionMatrix;
out vec3 vPlace;
void main() {
  vPlace = grownAt().place;
  gl_Position = projectionMatrix * viewMatrix * vec4(vPlace, 1.);
}`;
