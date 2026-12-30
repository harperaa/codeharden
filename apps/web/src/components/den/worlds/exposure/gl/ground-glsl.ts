/** What every shader here starts with. */
export const GLSL = `#version 300 es
precision highp float;
precision highp sampler2D;
const float TAU = 6.283185307;
`;

/** One triangle that covers the whole view. */
export const FULL_VIEW_VERTEX = `${GLSL}
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

/** The skyline and the hut on it, as distances, for the shaders that need the ground. */
export const GROUND = `
uniform sampler2D uRidge;
uniform vec2 uPole;
uniform float uHutSize;

// x: height of the near ridge at this place, y: of the far one.
vec2 ridgeAt(float x) {
  float last = float(textureSize(uRidge, 0).x) - 2.0;
  x = clamp(x, 0.0, last);
  int left = int(floor(x));
  vec2 a = texelFetch(uRidge, ivec2(left, 0), 0).rg;
  vec2 b = texelFetch(uRidge, ivec2(left + 1, 0), 0).rg;
  return mix(a, b, fract(x));
}

// Distance to the hut under the pole: walls, a roof with eaves and a stove pipe.
float hutDistance(vec2 p) {
  float base = ridgeAt(uPole.x).x;
  vec2 q = vec2(abs(p.x - uPole.x), p.y - base) / uHutSize;
  float walls = max(q.x - 10.0, -q.y - 9.0);
  float roof = max(max((q.x * 0.62 - q.y - 17.8) * 0.85, q.y + 8.0), q.x - 13.0);
  float pipe = max(abs((p.x - uPole.x) / uHutSize - 5.2) - 1.0, abs(q.y + 15.0) - 4.0);
  return max(min(min(walls, roof), pipe), q.y - 6.0) * uHutSize;
}
`;
