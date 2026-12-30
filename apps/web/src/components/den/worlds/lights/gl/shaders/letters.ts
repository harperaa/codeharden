import { COMMON, LINEAR_DEPTH } from "./common";

/** Seconds a letter is in the air, from the page to the space above its carriage. */
export const FLY = 1.5;
/** Of its way: from here on it is made of grains, though it still has its shape. */
const GRAINS_FROM = 0.6;
const GRAINS_ONLY = 0.8;

/**
 * Where a letter is at any moment. Each has one row in `uFlights`: where it starts and when it
 * leaves; the point it bends over, and its size; where it comes apart; its spin, turn, order and
 * brightness.
 */
const FLIGHTS = /* glsl */ `
uniform sampler2D uFlights;
uniform float uClock; // seconds since the sentence was read
struct Letter { vec3 place; float part, size, spin, turn, heat, bright; };
Letter letterAt(int row, float clock) {
  vec4 from = texelFetch(uFlights, ivec2(0, row), 0), over = texelFetch(uFlights, ivec2(1, row), 0);
  vec3 to = texelFetch(uFlights, ivec2(2, row), 0).xyz;
  vec4 way = texelFetch(uFlights, ivec2(3, row), 0);
  float since = clock - from.w, f = clamp(since / ${FLY}, 0., 1.);
  float e = f * f * (2.2 - 1.2 * f), u = 1. - e;
  Letter l;
  l.part = f;
  l.place = u * u * from.xyz + 2. * u * e * over.xyz + e * e * to;
  // It arrives with some speed left, and the air slows it.
  float after = max(0., since - ${FLY});
  l.place += 2. * (to - over.xyz) * (.8 / ${FLY}) * (1. - exp(-6. * after)) / 6.;
  l.size = over.w * mix(1., 4.6, smoothstep(0., .62, f)) * mix(1., 1.3, smoothstep(.7, 1., f));
  l.spin = way.x * e * u * 3.;
  l.turn = way.y * e * u * 2.;
  l.heat = smoothstep(0., .5, clock - way.z * .12);
  l.bright = mix(1., way.w, smoothstep(0., .4, f));
  return l;
}
// A point of the letter's own flat picture, in the hall.
vec3 inLetter(Letter l, vec2 q) {
  q *= l.size;
  float s = sin(l.spin), c = cos(l.spin), s2 = sin(l.turn), c2 = cos(l.turn);
  return l.place + vec3(c * q.x * c2 - s * q.y, s * q.x * c2 + c * q.y, q.x * s2);
}
const vec3 AMBER = vec3(1., .46, .075);
vec3 glowOf(Letter l) {
  float power = mix(mix(.45, 1.1, l.heat), 2.6, smoothstep(0., .5, l.part));
  return l.bright * power * mix(AMBER, vec3(.9), mix(.55, .12, l.heat) * (1. - l.part));
}
`;

export const LETTER_VERTEX = `precision highp float; precision highp int; precision highp sampler2D;${FLIGHTS}
in vec3 position;
in vec4 aPicture;
in float aRow;
uniform mat4 viewMatrix, projectionMatrix;
out vec2 vUv;
out vec3 vColour;
out float vWhole;
void main() {
  Letter l = letterAt(int(aRow + .5), uClock);
  vUv = mix(aPicture.xy, aPicture.zw, position.xy + .5);
  float whole = 1. - smoothstep(${GRAINS_FROM}, ${GRAINS_ONLY}, l.part);
  vColour = glowOf(l);
  vWhole = whole;
  gl_Position = whole > 0. ? projectionMatrix * viewMatrix * vec4(inLetter(l, position.xy), 1.) : vec4(2., 2., 2., 1.);
}`;

/** `uInk`: drawn on the finished picture, where the hall is kept dark for reading. */
export const LETTER_FRAGMENT = `${COMMON}
in vec2 vUv;
in vec3 vColour;
in float vWhole;
out vec4 outLetter;
uniform sampler2D uLetters;
uniform float uInk, uDay;
void main() {
  float a = texture(uLetters, vUv).a * vWhole;
  if (uInk < .5) outLetter = vec4(vColour * a * (1. - uDay), 0.);
  else if (uDay < .5) outLetter = vec4(pow(vColour / max(1., max(vColour.r, vColour.g)), vec3(.52)) * a, 0.);
  else outLetter = vec4(mix(vec3(.13, .14, .17), vec3(.86, .45, .02), clamp(vColour.r * 1.1 - .25, 0., 1.)) * a, a);
}`;

/**
 * The grains a letter is made of, and the block will be. Each knows its letter and its place in
 * it, its home in the block, and two moments: when it lets go and when it settles. Everything in
 * between follows from the clock, so nothing is worked out per grain anywhere else.
 */
export const GRAIN_VERTEX =
  `precision highp float; precision highp int; precision highp sampler2D;${FLIGHTS}
in vec3 position;
in vec4 aHome;   // in the block, and when it settles
in vec4 aLetter; // place in the letter across and up, its row, and when it lets go
in float aSeed;
uniform mat4 viewMatrix, projectionMatrix, uMirror;
uniform vec4 uBlockAt;
uniform vec3 uGrain; // size in a letter, size at home (metres), brightness
uniform vec2 uSize;
out vec3 vColour;
out float vThere;
out vec2 vPart;
out float vMetres;

vec3 inHall(vec3 p) {
  float s = sin(uBlockAt.w), c = cos(uBlockAt.w);
  return vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x) + uBlockAt.xyz;
}

vec3 grainAt(float clock, out float way) {
  vec3 start = inLetter(letterAt(int(aLetter.z + .5), clock), aLetter.xy), home = inHall(aHome.xyz);
  way = clamp((clock - aLetter.w) / (aHome.w - aLetter.w), 0., 1.);
  // It gathers speed, slows just before its place, and clicks in.
  float gather = way * way * (1.6 - .6 * way), hover = .004 + .03 * fract(aSeed * 5.3);
  float e = (1. - hover) * smoothstep(0., 1., gather / .94) + hover * smoothstep(.93, 1., way);
  // All of them are drawn together above the block, and spread out again over it.
  vec2 middle = uBlockAt.xz, out_ = home.xz - middle;
  vec3 waist = vec3(middle + (start.xz - middle) * .16 + out_ * .34, mix(home.y, start.y, .42)).xzy;
  float u = 1. - e;
  vec3 p = u * u * start + 2. * u * e * waist + e * e * home;
  // Round the block on the way down, all the same way, like filings finding a magnet.
  float swing = sin(e * PI_), wide = fract(aSeed * 7.31);
  vec2 off = p.xz - middle;
  float angle = swing * (.5 + .8 * wide), s = sin(angle), c = cos(angle);
  off = vec2(c * off.x - s * off.y, s * off.x + c * off.y);
  // A few take the long way round.
  off += normalize(off + vec2(.01, .4)) * swing * (.15 + 2.6 * pow(wide, 6.));
  p.xz = middle + off;
  p.y += swing * (fract(aSeed * 3.7) - .4) * .9;
  return p;
}

void main() {
  float way, before;
  vec3 p = grainAt(uClock, way), tail = grainAt(uClock - .02, before);
  Letter l = letterAt(int(aLetter.z + .5), uClock);
  float formed = smoothstep(${GRAINS_FROM}, ${GRAINS_ONLY}, l.part);
  float settled = uClock - aHome.w;
  // Settled grains glow up once and sink into the block they are now part of.
  float fused = settled < 0. ? 0. : smoothstep(.03, .22 + .5 * fract(aSeed * 17.9), settled);
  // Mostly fine, a few coarse.
  float coarse = pow(fract(aSeed * 13.7), 4.);
  float size = mix(uGrain.x, uGrain.y * (.5 + 1.1 * coarse), smoothstep(0., .4, way));

  vec4 head = viewMatrix * uMirror * vec4(p, 1.), end = viewMatrix * uMirror * vec4(tail, 1.);
  // The nearest are a little out of focus: larger, and as much fainter.
  float close = smoothstep(2.2, 5., p.z - uBlockAt.z) * smoothstep(0., .2, way) * (1. - smoothstep(.8, 1., way));
  float blur = 1. + 1.5 * close;
  size *= blur;
  vec4 a = projectionMatrix * head, b = projectionMatrix * end;
  vec2 d = (a.xy / a.w - b.xy / b.w) * uSize * .5;
  float moved = length(d);
  d = moved > .4 ? d / moved : vec2(1., 0.);
  float px = max(size * projectionMatrix[1][1] * uSize.y * .5 / a.w, .9);
  float stretch = min(moved, px * 4.) * step(.001, way) * step(way, .999);
  vec2 corner = d * (position.x * (px * .5 + stretch * .5) - stretch * .5) + vec2(-d.y, d.x) * position.y * px * .5;
  a.xy += corner / (uSize * .5) * a.w;
  vPart = position.xy;
  vMetres = a.w;
  float click = settled < 0. ? 0. : exp(-settled * 14.);
  // In a letter all are as bright as the letter was; on their own most only glow, a few are white-hot.
  float own = mix(l.bright, .2 + 1.5 * pow(fract(aSeed * 23.1), 3.), smoothstep(0., .35, way));
  float bright = uGrain.z * own * (1. + .8 * click) / (blur * blur) / (1. + stretch / px * .5);
  vColour = mix(vec3(1., .3, .035), vec3(1., .6, .24), clamp(own * .55, 0., 1.)) * bright;
  vThere = formed * (1. - fused);
  gl_Position = formed > 0. && fused < 1. ? a : vec4(2., 2., 2., 1.);
}`.replaceAll("PI_", "3.14159265");

export const GRAIN_FRAGMENT = `${COMMON}${LINEAR_DEPTH}
in vec3 vColour;
in float vThere;
in vec2 vPart;
in float vMetres;
uniform vec2 uSize;
uniform float uInk, uDay;
out vec4 outGrain;
void main() {
  float round_ = smoothstep(1., .35, length(vPart));
  float inFront = smoothstep(-.3, .1, metresAt(gl_FragCoord.xy / uSize) - vMetres + .18);
  float a = round_ * inFront * vThere;
  // By day they are ink: the finest nearly black, the ones that glow most amber.
  float glowing = smoothstep(.1, 1.6, vColour.r);
  vec3 ink = mix(vec3(.56, .25, .02), vec3(.93, .5, .03), glowing);
  if (uInk > .5) outGrain = vec4(ink, 1.) * a * (.55 + .45 * glowing);
  else outGrain = vec4(vColour * a * (1. - uDay), 0.);
}`;
