import { COMMON, FLAG } from "./common";
import { LAMPS } from "./lamps";

/** Where a pixel is in the hall, and which of its six banks of power that place belongs to. */
const PLACES = /* glsl */ `
in vec2 vUv;
uniform mat4 uUnproject;
uniform vec3 uEye;
uniform float uBanks[6];
vec3 placeAt(vec2 uv, float depth) {
  vec4 p = uUnproject * vec4(uv * 2. - 1., depth * 2. - 1., 1.);
  return p.xyz / p.w;
}
float bankAt(float z) {
  float b = clamp((-z - 6.) / 32., 0., 4.999);
  int i = int(b);
  return mix(uBanks[i], uBanks[i + 1], smoothstep(.3, .7, fract(b)));
}
`;

/**
 * Lights every visible point once. Compiled twice: for the hall, and with `MIRROR` for its image
 * in the wet floor. Alpha carries the light theme's picture: pale steel in white fog, 0..1.
 */
export const LIGHT_FRAGMENT = `${COMMON}${LAMPS}${PLACES}
out vec4 outLight;
uniform sampler2D uColour, uShape, uDepth, uOpen, uReflection;
uniform vec3 uAmbient, uAir, uOutside;
uniform float uDay, uFog;

// The faint light in the air itself, bank by bank, from a to b.
vec3 airBetween(vec3 a, vec3 b) {
  vec3 sum = vec3(0.);
  float metres = length(b - a), stride = min(metres, 200.) / 5., left = 1.;
  vec3 d = (b - a) / max(metres, .01);
  for (int k = 0; k < 5; k++) {
    vec3 p = a + d * stride * (float(k) + .5);
    float through = exp(-uExtinction * 1.6 * stride);
    sum += left * (1. - through) * bankAt(p.z) * uAir * (.55 + .9 * exp(-p.y * .07));
    left *= through;
  }
  return sum;
}

// Metal still hot from being cast. By day the same heat is amber pigment.
vec3 glowOf(float heat, float vein, float white) {
  float g = heat * heat * (.35 + 1.3 * vein);
  vec3 molten = vec3(1., .16, .008) * g * .62 + vec3(1., .3, .03) * pow(heat, 5.) * vein * 1.25;
  molten += vec3(1., .5, .17) * white * heat * 1.7;
  return uDay > .5 ? vec3(1., .5, .03) * (g * 2.2 + white * .8) : molten;
}

void main() {
  float depth = texture(uDepth, vUv).r;
  if (depth >= 1.) { outLight = vec4(uOutside, 1.); return; }
  vec3 P = placeAt(vUv, depth), eye = uEye;
#ifdef MIRROR
  // The reflection is drawn from under the floor: the last stretch starts where the ray left it.
  P.y = -P.y;
  eye.y = -eye.y;
  vec3 from = mix(eye, P, uEye.y / (uEye.y + max(0., P.y)));
#else
  vec3 from = eye;
#endif
  float metres = length(P - from) + .02;
  vec4 colour = texture(uColour, vUv), shape = texture(uShape, vUv);
  float flag = floor(shape.w), heat = fract(shape.w), turn = dither(gl_FragCoord.xy), bank = bankAt(P.z);
  Point p;
  p.place = P;
  p.normal = normalize(shape.xyz);
  p.view = normalize(eye - P);
  p.albedo = vec3(mix(colour.r * colour.r, colour.r * .8, uDay));
  p.shine = flag == ${FLAG.floor}. ? .035 : flag == ${FLAG.heated}. ? .3 : .12;
#ifdef MIRROR
  p.open = 1.;
  p.rough = max(.3, colour.a);
  vec3 light = lightOn(p, turn, 1);
#else
  p.open = texture(uOpen, vUv).r;
  p.rough = max(.13, colour.a);
  vec3 light = lightOn(p, turn, uShadowTaps);
#endif
  bool sign = flag == ${FLAG.sign}.;
  light += p.albedo * uAmbient * (sign ? .5 : 1.) * bank * (.55 + .45 * p.normal.y) * p.open;
  float pale = (.3 + colour.r * .62) * (.87 + .25 * p.normal.y) * (flag == ${FLAG.heated}. ? .6 : 1.);
  float day = pow((sign ? .16 : pale) * mix(.42, 1., p.open), 1.25);
#ifndef MIRROR
  if (flag == ${FLAG.floor}.) {
    float fresnel = .02 + .98 * pow(1. - max(0., p.view.y), 5.);
    float mirror = max(0., fresnel * (1. - colour.a * 1.25));
    vec2 ripple = p.normal.xz * vec2(.6, 1.) * min(1., 22. / metres) * .9;
    vec4 seen = textureLod(uReflection, vUv + ripple * vec2(.35, .5), colour.a * 7. + .3);
    seen = mix(seen, textureLod(uReflection, vUv + ripple * vec2(.2, 1.1), 3.4), .35);
    light = light * (1. - mirror) + seen.rgb * mirror;
    day = mix(.66 + .8 * colour.r * colour.r, seen.a, clamp(fresnel * 1.1 + .12, 0., 1.) * (1. - colour.a));
  }
#endif
  if (sign) light += vec3(.055, .064, .08) * heat * (1. - uDay);
  else if (heat > .004) { light = light * (1. - .72 * heat) + glowOf(heat, colour.g, colour.b); day = mix(day, 1., heat); }
  light = light * exp(-uExtinction * metres) + airBetween(from, P);
#ifdef MIRROR
  light += hazeReflected(from, (P - from + vec3(0., 1e-3, 0.)) / metres, metres) * .012;
#endif
  float fog = 1. - exp(-uFog * metres * (.8 + .5 * exp(-P.y * .09)) * mix(3.2, 1., bank));
  outLight = vec4(light, mix(day, 1., fog * (sign ? .84 : 1.)));
}`;

/** How open each point is to the air, from the depth alone. Drawn only when something solid moved. */
export const OPENNESS_FRAGMENT = `${COMMON}${PLACES}
out vec4 outOpen;
uniform sampler2D uDepth, uShape;
uniform mat4 uProject;
void main() {
  float depth = texture(uDepth, vUv).r;
  if (depth >= 1.) { outOpen = vec4(1.); return; }
  vec3 P = placeAt(vUv, depth), N = normalize(texture(uShape, vUv).xyz);
  float hidden = 0., start = dither(gl_FragCoord.xy) * 6.283;
  for (int k = 0; k < 14; k++) {
    float angle = start + float(k) * 2.4, y = 1. - (float(k) + .5) / 14., r = sqrt(1. - y * y);
    vec3 d = vec3(cos(angle) * r, y, sin(angle) * r);
    if (dot(d, N) < 0.) d = reflect(d, N);
    float reach = mix(.5, 5.5, fract(float(k) * .618 + start));
    vec3 S = P + N * .06 + normalize(d + N * .4) * reach;
    vec4 clip = uProject * vec4(S, 1.);
    vec2 uv = clip.xy / clip.w * .5 + .5;
    if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) continue;
    float solid = length(placeAt(uv, texture(uDepth, uv).r) - uEye), here = length(S - uEye);
    hidden += step(solid, here - .08) * smoothstep(9., 1., here - solid);
  }
  outOpen = vec4(pow(clamp(1. - hidden / 14., 0., 1.), 1.6));
}`;

/** Light caught in the air, with the shafts the hall cuts out of it. Drawn at half size. */
export const HAZE_FRAGMENT = `${COMMON}${LAMPS}${PLACES}
out vec4 outHaze;
uniform sampler2D uDepth, uNoise;

// Sixteen different offsets in every four by four pixels; \`SOFTEN_FRAGMENT\` averages them again.
float offsetAt(ivec2 p) {
  int order[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(order[(p.y & 3) * 4 + (p.x & 3)]) + .5) / 16.;
}

void main() {
  vec3 P = placeAt(vUv, texture(uDepth, vUv).r), d = P - uEye;
  float metres = min(length(d), 215.), offset = offsetAt(ivec2(gl_FragCoord.xy));
  d = normalize(d);
  if (P.z < uDoor.y) metres = min(metres, (uDoor.y - uEye.z) / d.z);
  vec3 sum = vec3(0.);
  for (int i = 0; i < uLamps; i++) {
    if (uLampAir[i].y <= 0.) continue;
    // Samples crowd where the ray passes the lamp, since that is where the light is.
    vec3 q = uEye - uLampPlace[i].xyz;
    float nearest = -dot(q, d), size = uLampColour[i].w, reach = uLampAir[i].w;
    float miss = sqrt(max(1e-3, dot(q, q) - nearest * nearest) + size * size * .35);
    float a0 = atan(-nearest / miss), a1 = atan((metres - nearest) / miss), caught = 0.;
    for (int k = 0; k < uHazeSteps; k++) {
      float along = nearest + miss * tan(mix(a0, a1, (float(k) + offset) / float(uHazeSteps)));
      vec3 S = uEye + d * along, l = S - uLampPlace[i].xyz;
      float far = length(l);
      l /= far;
      float sent = sentTowards(i, l, S);
      if (sent < .003) continue;
      const float g = .45; // the air passes most light on ahead, so lamps facing you bloom
      float towardsEye = (1. - g * g) / pow(1. + g * g + 2. * g * dot(l, d), 1.5);
      float wisps = texture(uNoise, vec2(S.x * .016, S.z * .013 + S.y * .021)).r;
      float density = .5 + .75 * wisps + .7 * exp(-S.y * .22);
      float seen = unshadowed(i, l, far, vec2(0.), .15 + far * .012);
      caught += sent * seen * towardsEye * density * exp(-uExtinction * (far + along)) / (1. + far * far / (reach * reach));
    }
    sum += uLampColour[i].rgb * uLampAir[i].y * caught * (a1 - a0) / (miss * float(uHazeSteps));
  }
  outHaze = vec4(sum * .0135, 1.);
}`;
