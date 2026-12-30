import { GLSL, GROUND } from "./ground-glsl";

/** The ground stands in front of the sky: it takes the light away where it is. */
export const LAND_FRAGMENT = `${GLSL}${GROUND}
uniform vec2 uSize;
uniform float uRatio;
out vec4 cover;

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uRatio - gl_FragCoord.y) / uRatio;
  vec2 ridge = ridgeAt(p.x);
  float land = clamp((p.y - min(ridge.x, ridge.y)) * uRatio + 0.5, 0.0, 1.0);
  float hut = clamp(0.5 - hutDistance(p) * uRatio, 0.0, 1.0);
  cover = vec4(0.0, 0.0, 0.0, max(land, hut));
}`;

/**
 * Develops the exposure once: as a photograph in the dark theme, as the astronomer's glass negative
 * in the light one. Adds the sky's own glow, the ground, grain, the shutter, and the white edge of
 * the print the picture becomes while the factory is stopped.
 */
export const DEVELOP_FRAGMENT = `${GLSL}${GROUND}
uniform sampler2D uExposure, uPrevious, uNoise;
uniform vec2 uSize;
uniform vec3 uAmber;
uniform float uRatio, uBlend, uFar, uHorizon, uLight, uTown, uWindow, uPrint, uShutter, uOpen;
uniform float uFlash, uQuiet;
out vec4 picture;

// Slow unevenness, the size of "cell": smooth between the texture's points.
float drift(vec2 p, vec2 cell, float offset) {
  vec2 q = p / cell + offset;
  vec2 whole = floor(q);
  vec2 f = q - whole;
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return texture(uNoise, (whole + f + 0.5) / 512.0).g;
}
float brightness(vec3 color) {
  return dot(color, vec3(0.3, 0.59, 0.11));
}

// Seven blades closing on the still point.
float shutter(vec2 fromPole) {
  if (uShutter <= 0.001) return 1.0;
  float widest = -1e9;
  for (int i = 0; i < 7; i++) {
    float angle = float(i) * TAU / 7.0 + uShutter * 0.9;
    widest = max(widest, dot(fromPole, vec2(cos(angle), sin(angle))));
  }
  float opening = mix(uFar * 1.12, -6.0, uShutter);
  return clamp((opening - widest) * uRatio * 0.5 + 0.5, 0.0, 1.0);
}

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uRatio - gl_FragCoord.y) / uRatio;
  vec3 light = mix(texelFetch(uPrevious, pixel, 0).rgb, texelFetch(uExposure, pixel, 0).rgb, uBlend);

  vec2 ridge = ridgeAt(p.x);
  float hut = clamp(0.5 - hutDistance(p) * uRatio, 0.0, 1.0);
  float near = max(clamp((p.y - ridge.x) * uRatio + 0.5, 0.0, 1.0), hut);
  float far = clamp((p.y - ridge.y) * uRatio + 0.5, 0.0, 1.0);

  // Airglow along the horizon, and over a place with people the glow of its town.
  float height = max(0.0, (uHorizon - p.y) / uHorizon);
  float air = 0.55 * drift(p, vec2(430.0, 210.0), 7.3)
    + 0.30 * drift(p, vec2(170.0, 95.0), 61.7)
    + 0.15 * drift(p, vec2(58.0, 44.0), 130.2);
  float airglow = exp(-height * 3.3) * (0.72 + 0.56 * air);
  float dome = exp(-pow((p.x - uSize.x * 0.70) / (uSize.x * 0.24), 2.0));
  float town = (exp(-height * 4.6) * (0.35 + 0.65 * dome) + 0.42 * exp(-height * 1.35)) * uTown;

  // The lit window's light on the ground in front of the hut.
  vec2 door = vec2(uPole.x, ridgeAt(uPole.x).x - 4.0);
  float spill = exp(-length((p - door) * vec2(1.0, 2.3)) / (23.0 * uHutSize)) * uWindow;
  spill *= step(-3.0, p.y - ridge.x);

  float fromPole = length(p - uPole);
  float open = shutter(p - uPole);
  float fine = texelFetch(uNoise, pixel & 511, 0).r - 0.5;
  float coarse = texelFetch(uNoise, (pixel / 2 + 137) & 511, 0).r - 0.5;
  vec3 color;

  if (uLight < 0.5) {
    float vignette = 1.0 - 0.42 * pow(fromPole / uFar, 2.2);
    vec3 sky = vec3(0.0132, 0.0152, 0.0190) * (0.75 + 0.5 * air)
      + vec3(0.068, 0.076, 0.081) * airglow * (0.62 + 0.38 * uOpen)
      + vec3(0.150, 0.138, 0.130) * town;
    sky *= vignette * uQuiet * uOpen;
    vec3 total = sky + light * vignette * (1.0 + uFlash);
    vec3 land = vec3(0.0062, 0.0074, 0.0095) * (0.55 + 0.9 * drift(p, vec2(60.0, 14.0), 0.0));
    vec3 hills = mix(sky * 0.30 + vec3(0.006, 0.008, 0.011), land, 0.25);
    total = mix(total, hills + light, far);
    total = mix(total, land + light, near);
    total = (total + uAmber * spill * 0.14) * open;
    color = 1.0 - exp(-total * 1.16);
    float bright = brightness(color);
    color = mix(color, bright * vec3(1.02, 1.0, 0.965) * 0.80 + 0.018, uPrint);
    color += (fine * 0.050 + coarse * 0.030) * (0.42 + 1.5 * sqrt(max(bright, 0.0))) * (1.0 - 0.6 * near);
  } else {
    // Light left silver behind, so the sky's glow is grey, the stars are dark and the ground is clear.
    vec2 toEdge = min(p, uSize - p);
    float rim = min(toEdge.x, toEdge.y);
    float density = 0.13 + 0.05 * air + 0.15 * airglow + 0.34 * town;
    density += 0.11 * exp(-rim / (16.0 + 22.0 * drift(p, vec2(130.0), 31.0)));
    density += 0.10 * exp(-length(p - vec2(uSize.x, 0.0)) / (uSize.x * 0.10));
    density *= (0.35 + 0.65 * uOpen) * (0.8 + 0.2 * uQuiet);
    vec3 total = density * vec3(0.99, 1.0, 1.06) + light * (1.0 + uFlash);
    vec3 land = vec3(0.040, 0.036, 0.030) + 0.03 * drift(p, vec2(90.0, 22.0), 0.0);
    total = mix(total, vec3(density * 0.62) + light, far);
    total = mix(total, land + light, near);
    total += uAmber * spill * 0.28;
    total = 2.05 * (1.0 - exp(-total / 2.05)); // glass only gets so dense, so ink keeps its colour
    color = vec3(0.955, 0.958, 0.946) * exp(-total * open);
    float bright = brightness(color);
    color = mix(color, bright * vec3(1.012, 1.0, 0.975), uPrint);
    color += (fine * 0.045 + coarse * 0.030) * (0.35 + 1.1 * (1.0 - bright)) * (1.0 - 0.5 * near);
  }

  if (uPrint > 0.001) {
    vec2 toEdge = min(p, uSize - p);
    float rim = min(toEdge.x, toEdge.y);
    float margin = 13.0 * uPrint;
    float outside = clamp((margin - rim) * uRatio + 0.5, 0.0, 1.0);
    float border = clamp((margin + 7.0 * uPrint - rim) * uRatio + 0.5, 0.0, 1.0);
    vec3 paper = uLight < 0.5 ? vec3(0.58, 0.575, 0.56) : vec3(0.985, 0.985, 0.975);
    vec3 table = uLight < 0.5 ? vec3(0.030, 0.031, 0.034) : vec3(0.80, 0.80, 0.79);
    color = mix(color, paper + fine * 0.02, border * uPrint);
    color = mix(color, table + fine * 0.012, outside);
  }
  picture = vec4(color, 1.0);
}`;
