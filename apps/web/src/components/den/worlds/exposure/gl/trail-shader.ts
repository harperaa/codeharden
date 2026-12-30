import { GLSL } from "./ground-glsl";

/**
 * Arcs. One ribbon per stretch of an arc; the fragment knows its exact distance to the true circle,
 * so lines are smooth at every radius without any multisampling.
 *
 * Attributes: `aTime` (from, to, radius, slot; slot -1: a background star with its own radius),
 * `aKind` (`ArcKind`, seed, angle at midnight, gain), `aEdge` (how it begins, how it ends,
 * 1: only over a dark site, warmth). The table `uLooks` holds, for each slot, in row 0 dim, cooled,
 * pulse and boost, and in row 1 the radius and how far round its star is.
 */
export const TRAIL_VERTEX = `${GLSL}
layout(location = 0) in vec4 aTime;
layout(location = 1) in vec4 aKind;
layout(location = 2) in vec4 aEdge;
uniform vec2 uSize, uPole;
uniform float uNow, uDay, uHub, uDeep, uBackground, uLine;
uniform sampler2D uLooks;
flat out vec4 vTime, vKind, vEdge, vLook;
flat out vec2 vAngles;
flat out float vHalf;
out float vAngle;

void main() {
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0); // out of view until there is something to draw
  int kind = int(aKind.x + 0.5);
  bool background = aTime.w < 0.0;
  int slot = int(aTime.w);
  // Another star's trail is as long as the day so far; an arc of work ends at its own star.
  vec2 place = background ? vec2(aTime.z, uNow) : texelFetch(uLooks, ivec2(slot, 1), 0).xy;
  float radius = place.x;
  float head = place.y;
  float to = min(aTime.y, head);
  if (to < aTime.x || (kind == 8 && head < aTime.y - 0.6)) return;

  vec4 look = background
    ? vec4(uBackground, 1.0, -1.0, 1.0)
    : texelFetch(uLooks, ivec2(slot, 0), 0);
  float gain = aKind.w;
  if (background) {
    gain *= mix(1.0, uDeep, aEdge.z);
    // The other stars hold back where the conversation is.
    if (uHub > 0.0) gain *= mix(0.2, 1.0, smoothstep(uHub * 0.6, uHub * 1.12, radius));
    if (gain < 0.004) return;
  }

  float halfWidth = (background ? 3.0 : kind == 8 ? 34.0 : 21.0) * uLine;
  float start = aTime.x / uDay * TAU + aKind.z;
  float end = to / uDay * TAU + aKind.z;
  float pad = halfWidth / radius;
  float stepAngle = (end - start + 2.0 * pad) / 64.0;
  float angle = start - pad + stepAngle * float(gl_VertexID >> 1);
  bool outer = (gl_VertexID & 1) == 1;
  // The outer edge is pushed out so the ribbon's straight pieces still cover the curve.
  float r = outer ? (radius + halfWidth) / cos(stepAngle * 0.5) : max(0.0, radius - halfWidth);
  vec2 p = uPole + vec2(-sin(angle), cos(angle)) * r;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
  vTime = vec4(aTime.x, to, radius, aTime.y > head ? 1.0 : 0.0);
  vKind = vec4(aKind.xyz, gain);
  vEdge = aEdge;
  vLook = look;
  vAngles = vec2(start, end);
  vHalf = halfWidth;
  vAngle = angle;
}`;

export const TRAIL_FRAGMENT = `${GLSL}
uniform vec2 uSize, uPole;
uniform float uRatio, uLine, uRush, uFine, uQuietFrom;
uniform vec3 uColors[10];
uniform sampler2D uNoise;
flat in vec4 vTime, vKind, vEdge, vLook;
flat in vec2 vAngles;
flat in float vHalf;
in float vAngle;
out vec4 exposure;

float along(float s, float seed) {
  return texture(uNoise, vec2(s / 512.0, seed * 0.913 + 0.31)).g;
}
float grainAt(vec2 q) {
  return 0.5 * texture(uNoise, q / 512.0).g + 0.5 * texture(uNoise, q * 0.43 / 512.0 + 0.37).g;
}
float bell(float squaredDistance, float width) {
  return exp(-squaredDistance / (2.0 * width * width));
}

// Another star's trail, with its own point of light at the end while the shutter is open. Beside
// the sky of a phone held sideways, where the conversation is, it holds back.
vec3 backgroundTrail(float off, float s, float left, float x) {
  float width = max(0.62 / uRatio, 0.55);
  float beyond = max(max(-s, -left), 0.0);
  float line = bell(off * off + beyond * beyond, width) * (0.86 + 0.28 * along(s * 0.6, vKind.y));
  float head = vTime.w * (1.1 + uRush * 3.4) * exp(-(left * left + off * off) / 1.6);
  vec3 warm = vec3(1.0) + max(vEdge.w, 0.0) * vec3(0.05, 0.0, -0.10);
  float quiet = 1.0 - 0.84 * smoothstep(uQuietFrom - 40.0, uQuietFrom + 70.0, x);
  return uColors[0] * warm * (line + head) * vKind.w * vLook.x * quiet;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uRatio - gl_FragCoord.y) / uRatio - uPole;
  float radius = vTime.z;
  float angle = atan(-p.x, p.y);
  angle += TAU * floor((vAngle - angle) / TAU + 0.5);
  float s = (angle - vAngles.x) * radius; // pixels from the beginning, along the arc
  float total = (vAngles.y - vAngles.x) * radius;
  float left = total - s;
  float off = length(p) - radius;
  int kind = int(vKind.x + 0.5);
  if (kind == 0) {
    exposure = vec4(backgroundTrail(off, s, left, p.x + uPole.x), 0.0);
    return;
  }

  // Sent back by review: the telescope was knocked, the line jumps and then settles.
  if (vEdge.x > 1.5) {
    s -= 5.0 * uLine;
    float after = max(s, 0.0) / uLine;
    off -= 2.8 * uLine * exp(-after / 13.0) * cos(after / 4.2);
  }
  if (vEdge.y > 1.5) left -= 1.0;
  // Broken: it frays before the end.
  if (vEdge.y > 2.5) {
    off += 2.6 * uLine * smoothstep(16.0 * uLine, 0.0, left) * sin(left * 0.42 / uLine);
  }
  // Stretches that go on into each other share the light where they meet; open ends are round.
  float share = 1.0, before = 0.0, after = 0.0;
  if (vEdge.x < 0.5) share *= smoothstep(-1.6, 1.6, s);
  else before = max(-s, 0.0);
  if (vEdge.y < 0.5 && vTime.w < 0.5) share *= smoothstep(-1.6, 1.6, left);
  else after = max(-left, 0.0);

  float squared = off * off + before * before + after * after;
  float distance = sqrt(squared);
  float d = distance / uLine;
  float seed = vKind.y * 7.0;
  float cooled = vLook.y, pulseAt = vLook.z, boost = vLook.w;
  float core, glow;
  if (kind == 8) {
    float size = (1.5 + 0.35 * fract(seed * 3.0)) * mix(1.0, 1.8, clamp((boost - 1.0) * 0.33, 0.0, 1.0));
    core = bell(d * d, size) * 2.5;
    glow = 0.30 * exp(-d / 3.6) + 0.05 * exp(-d / 10.0) * min(boost, 3.0);
  } else if (kind == 9) {
    core = exp(-d * d / 4.4) * 1.7;
    glow = 0.35 * exp(-d / 5.0);
  } else {
    float width = (kind == 3 ? 0.92 : kind == 4 ? 0.8 : 0.74) * uLine;
    if (cooled < 0.5) width *= mix(0.72, 1.0, uFine);
    core = bell(squared, max(width, max(0.62 / uRatio, 0.5)));
    glow = 0.105 * exp(-d / 3.4) + 0.028 * exp(-d / 8.5);
    float density = 0.80 + 0.4 * along(s * 0.8, vKind.y);
    if (kind == 1 || kind == 6) { // waiting: too little light for a line, only grains of silver
      float clump = grainAt(vec2(s * 0.62, off * 0.7) / uLine + vKind.y * 311.0);
      density = smoothstep(0.38, 0.72, clump) * 1.35 + 0.20;
      core = bell(d * d, 1.25) * 0.8;
      glow *= 0.55;
    }
    core *= density;
    glow *= density;
  }
  if (cooled < 0.5 && kind < 8) glow *= uFine * uFine;
  float fade = clamp(1.0 - squared / (vHalf * vHalf), 0.0, 1.0); // nothing reaches the ribbon's edge
  glow *= fade * fade;

  // The light that runs along your own request when it ships.
  float minute = mix(vTime.x, vTime.y, clamp(s / max(total, 0.001), 0.0, 1.0));
  float pulse = 0.0;
  if (pulseAt >= 0.0) {
    float q = (minute - pulseAt) / 9.0;
    pulse = exp(-q * q) * 3.4 + (minute < pulseAt ? (boost - 1.0) * 0.42 : 0.0);
  }
  vec3 silver = uColors[8] * mix(vec3(1.05, 1.0, 0.92), vec3(1.0), fract(seed * 5.3));
  vec3 color = mix(uColors[kind == 8 ? 7 : kind], silver, cooled);
  if (pulse > 0.0) color = mix(color, uColors[7], clamp(pulse * 0.55, 0.0, 0.8));
  float flare = 1.0 + pulse + (kind == 8 ? boost - 1.0 : 0.0);
  exposure = vec4(color * (core + glow) * vKind.w * share * vLook.x * flare, 0.0);
}`;
