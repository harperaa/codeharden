/** GLSL every program shares. Lengths are metres, light is linear. */

/** Lamps that can burn at once, and the picture their shadows share: `columns` x `rows` tiles. */
export const MAX_LAMPS = 20;
export const SHADOW_ATLAS = { columns: 5, rows: 4, tile: 512 };

/** Material flags the light pass reads back, beside plain steel (0). The fraction is a piece's heat, or a sign's shine. */
export const FLAG = { floor: 1, heated: 2, sign: 5 };

export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
precision highp samplerCube;
const float PI = 3.14159265;

// Distance as 0..1, finest close to the lamp, up to about 500 metres.
float encodeDistance(float metres) { return log2(1. + metres) / 9.; }

vec2 signs(vec2 v) { return vec2(v.x >= 0. ? 1. : -1., v.y >= 0. ? 1. : -1.); }

// Every direction on one square, for a lamp that shines all round.
vec2 octahedron(vec3 d) {
  d /= abs(d.x) + abs(d.y) + abs(d.z);
  vec2 p = d.y >= 0. ? d.xz : (1. - abs(d.zx)) * signs(d.xz);
  return p * .5 + .5;
}
vec3 fromOctahedron(vec2 uv) {
  uv = uv * 2. - 1.;
  vec3 d = vec3(uv.x, 1. - abs(uv.x) - abs(uv.y), uv.y);
  if (d.y < 0.) d.xz = (1. - abs(d.zx)) * signs(d.xz);
  return normalize(d);
}

float dither(vec2 pixel) { return fract(52.9829189 * fract(dot(pixel, vec2(.06711056, .00583715)))); }
float greatest(vec3 v) { return max(v.r, max(v.g, v.b)); }
`;

export const FULLSCREEN_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * .5 + .5;
  gl_Position = vec4(position.xy, 0., 1.);
}`;

/** Depth to metres from the eye, through `uDepthScale` (see `Renderer.project`). */
export const LINEAR_DEPTH = /* glsl */ `
uniform sampler2D uDepth;
uniform vec2 uDepthScale;
float metresAt(vec2 uv) { return uDepthScale.x / (uDepthScale.y - texture(uDepth, uv).r); }
`;
