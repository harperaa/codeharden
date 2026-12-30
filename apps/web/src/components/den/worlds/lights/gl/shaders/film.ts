import { COMMON, LINEAR_DEPTH } from "./common";

/** Averages four by four pixels, but never across the edge of something. */
export const SOFTEN_FRAGMENT = `${COMMON}${LINEAR_DEPTH}
in vec2 vUv;
out vec4 outSoft;
uniform sampler2D uPicture;
uniform vec2 uPixel;
void main() {
  float here = metresAt(vUv), weight = 0.;
  vec3 sum = vec3(0.);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec2 uv = vUv + (vec2(x, y) - 1.5) * uPixel;
    float w = exp(-abs(metresAt(uv) - here) / (here * .025 + .1)) + 1e-5;
    sum += texture(uPicture, uv).rgb * w;
    weight += w;
  }
  outSoft = vec4(sum / weight, 1.);
}`;

/** The hall and its haze together, with crisp silhouettes although the haze is half the size. */
export const JOIN_FRAGMENT = `${COMMON}${LINEAR_DEPTH}
in vec2 vUv;
out vec4 outPicture;
uniform sampler2D uLit, uHaze;
uniform vec2 uPixel;
void main() {
  vec4 lit = texture(uLit, vUv);
  float here = metresAt(vUv), weight = 0.;
  vec3 sum = vec3(0.);
  for (int k = 0; k < 4; k++) {
    vec2 uv = vUv + (vec2(k & 1, k >> 1) - .5) * uPixel;
    float w = 1. / (.0015 + abs(metresAt(uv) - here) / here);
    sum += texture(uHaze, uv).rgb * w;
    weight += w;
  }
  outPicture = vec4(lit.rgb + sum / weight, lit.a);
}`;

/** Bloom, half: each picture half the size of the one before. */
export const SHRINK_FRAGMENT = `${COMMON}
in vec2 vUv;
out vec4 outBloom;
uniform sampler2D uPicture;
uniform vec2 uPixel;
void main() {
  vec3 sum = vec3(0.);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
    sum += min(texture(uPicture, vUv + vec2(x, y) * uPixel * .9).rgb, vec3(60.)) * float((2 - abs(x)) * (2 - abs(y)));
  outBloom = vec4(sum / 16., 1.);
}`;

/** And back up, each laid over the next larger one. */
export const GROW_FRAGMENT = `${COMMON}
in vec2 vUv;
out vec4 outBloom;
uniform sampler2D uPicture, uLarger;
uniform vec2 uPixel;
void main() {
  vec3 sum = vec3(0.);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
    sum += texture(uPicture, vUv + vec2(x, y) * uPixel).rgb * float((2 - abs(x)) * (2 - abs(y)));
  outBloom = vec4(mix(texture(uLarger, vUv).rgb, sum / 16., .62), 1.);
}`;

/** Exposure, tone, grain. By day the same light becomes pigment in white fog. */
export const FILM_FRAGMENT = `${COMMON}
in vec2 vUv;
out vec4 outScreen;
uniform sampler2D uPicture, uBloom;
uniform float uDay, uGrain;
uniform vec4 uReading;      // the part kept calm for the words: right edge, top edge, and their softness
uniform vec2 uSize;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec3 toneMap(vec3 x) {
  x = mat3(.94, .035, .025, .04, .92, .04, .02, .06, .92) * x;
  return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.);
}
vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1. / 2.4)) - .055, step(.0031308, c)); }

// The hall has one sample per pixel, so its edges are smoothed here, on what the eye will see.
vec4 seen(vec2 uv) { vec4 c = texture(uPicture, uv); c.rgb /= 1. + greatest(c.rgb); return c; }
float brightness(vec4 c) { return uDay > .5 ? c.a - dot(c.rgb, vec3(.25)) : sqrt(dot(c.rgb, vec3(.3, .55, .15))); }
vec4 smoothed() {
  vec2 px = 1. / uSize;
  vec4 middle = seen(vUv);
  float m = brightness(middle), nw = brightness(seen(vUv + vec2(-1., 1.) * px)), ne = brightness(seen(vUv + px));
  float sw = brightness(seen(vUv - px)), se = brightness(seen(vUv + vec2(1., -1.) * px));
  float low = min(m, min(min(nw, ne), min(sw, se))), high = max(m, max(max(nw, ne), max(sw, se)));
  if (high - low > max(.012, high * .09)) {
    vec2 edge = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
    float least = min(abs(edge.x), abs(edge.y)) + max((nw + ne + sw + se) * .03, .004);
    edge = clamp(edge / least, -7., 7.) * px;
    vec4 near = .5 * (seen(vUv - edge / 6.) + seen(vUv + edge / 6.));
    vec4 wide = near * .5 + .25 * (seen(vUv - edge * .5) + seen(vUv + edge * .5));
    float w = brightness(wide);
    middle = w < low || w > high ? near : wide;
  }
  middle.rgb /= max(.004, 1. - greatest(middle.rgb));
  return middle;
}

// Behind the words the hall never gets brighter than they can be read on.
float calm() {
  vec2 past = max((vUv - uReading.xy) / uReading.zw, 0.);
  return 1. - smoothstep(0., 1., length(past));
}
vec3 night(vec3 light, float words, float grain) {
  vec2 off = vUv - .5;
  light *= 1. - .55 * dot(off, off);
  float m = greatest(light);
  vec3 c = toneMap(light * m / (m + .011)); // a toe, so black stays black
  float lum = dot(c, vec3(.2126, .7152, .0722));
  c = toScreen(c * mix(1., min(1., .013 * (1. + lum) / max(lum, 1e-4)), words));
  lum = dot(c, vec3(.3, .6, .1));
  return c + grain * (.0035 + .03 * sqrt(lum) * (1. - lum));
}
vec3 day(vec3 light, float pale, float words, float grain) {
  const vec3 FOG = vec3(.955, .961, .968);
  light *= .6;
  float m = greatest(light);
  vec3 ink = (1.03 - pow(light / max(m, 1e-4), vec3(.45))) * 1.75 * m / (1. + m * .9);
  ink *= 1. - .72 * smoothstep(3., 16., m); // the heart of a lamp is white
  vec3 c = mix(vec3(.33, .36, .41), FOG, smoothstep(0., 1., pale));
  c = mix(c, vec3(.985), (1. - exp(-m * 1.1)) * .8) * exp(-ink * 1.15);
  return mix(c, FOG, .9 * words) + grain * .011;
}

void main() {
  vec4 picture = smoothed();
  vec3 light = picture.rgb + texture(uBloom, vUv).rgb * mix(.085, .16, uDay);
  float grain = hash(gl_FragCoord.xy + uGrain * 61.7) + hash(gl_FragCoord.xy * 1.7 + 9. + uGrain * 23.) - 1.;
  outScreen = vec4(uDay < .5 ? night(light, calm(), grain) : day(light, picture.a, calm(), grain), 1.);
}`;
