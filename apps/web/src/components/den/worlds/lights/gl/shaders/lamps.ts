import { MAX_LAMPS, SHADOW_ATLAS } from "./common";

const { columns, rows, tile } = SHADOW_ATLAS;
/** Keeps a lookup inside its own tile. */
const TILE_EDGE = (0.8 / tile).toFixed(5);

/** The lamps as uniforms, their shadows, and how each sends its light out. See `LampPool`. */
export const LAMPS = /* glsl */ `
uniform int uLamps;
uniform vec4 uLampPlace[${MAX_LAMPS}];  // where, and its tile of the shadow atlas (below 0: no shadows)
uniform vec4 uLampColour[${MAX_LAMPS}]; // colour times power, and how big the source is
uniform vec4 uLampShape[${MAX_LAMPS}];  // direction; whole part: see LAMP_SHAPE, fraction: how wide
uniform vec4 uLampAir[${MAX_LAMPS}];    // bounce, haze, softness of its shadows, reach in the haze
uniform sampler2DShadow uShadows;
uniform float uExtinction;              // how much of the light the air takes, per metre
uniform vec4 uDoor;                     // the great door: centre x, z, half its gap, height
uniform int uShadowTaps, uHazeSteps;

const vec2 ATLAS = vec2(${columns}., ${rows}.);

// How much of lamp i arrives \`metres\` away in direction d (from the lamp), past everything solid.
float unshadowed(int i, vec3 d, float metres, vec2 jitter, float bias) {
  float tile = max(0., uLampPlace[i].w);
  bool door = uLampShape[i].w >= 3.;
  vec2 uv = door ? vec2(-d.x, d.y) / max(d.z, 1e-3) / .4 + .5 : octahedron(d);
  uv = clamp(uv + jitter, ${TILE_EDGE}, 1. - ${TILE_EDGE});
  uv = (uv + vec2(mod(tile, ATLAS.x), floor(tile / ATLAS.x))) / ATLAS;
  float seen = texture(uShadows, vec3(uv, encodeDistance(max(0., metres - bias))));
  return uLampPlace[i].w < 0. ? 1. : seen;
}

// How much lamp i sends out in direction d: everywhere, a cone, a sheet, or through the door.
float sentTowards(int i, vec3 d, vec3 P) {
  float shape = uLampShape[i].w, width = fract(shape), facing = dot(d, uLampShape[i].xyz), sent = 1.;
  if (shape >= 3.) {
    vec2 q = uLampPlace[i].xy + d.xy * ((uDoor.y - uLampPlace[i].z) / max(d.z, 1e-3));
    float edge = .12 + max(0., P.z - uDoor.y) * .011;
    float across = smoothstep(uDoor.z + edge, uDoor.z - edge, abs(q.x - uDoor.x));
    float under = smoothstep(uDoor.w + edge, uDoor.w - edge, q.y);
    sent = P.z < uDoor.y ? 1. : across * under * min(1., uDoor.z / edge);
  } else if (shape >= 2.) {
    float off = facing / width;
    off *= off;
    sent = exp(-min(40., off * off));
  } else if (shape >= 1.) sent = smoothstep(width, mix(width, 1., .45), facing);
  return sent;
}

const vec2 TAPS[4] = vec2[4](vec2(-.94, .28), vec2(.32, .9), vec2(.86, -.42), vec2(-.3, -.72));

struct Point { vec3 place, normal, view, albedo; float rough, shine, open; };

// All light arriving at a point: straight from each lamp, and once more off the hall around it.
vec3 lightOn(Point p, float turn, int taps) {
  vec3 sum = vec3(0.);
  float a = p.rough * p.rough, a2 = a * a, nv = max(.05, dot(p.normal, p.view));
  float s = sin(turn * 6.283), c = cos(turn * 6.283);
  mat2 spin = mat2(c, s, -s, c);
  for (int i = 0; i < uLamps; i++) {
    vec3 to = uLampPlace[i].xyz - p.place;
    float far2 = dot(to, to), far = sqrt(far2), size = uLampColour[i].w, reach = uLampAir[i].w;
    vec3 L = to / far, light = uLampColour[i].rgb * exp(-uExtinction * far);
    float nl = dot(p.normal, L);
    // Bounced light: soft, without shadows, so silhouettes still read on the dark side.
    float bounce = uLampAir[i].x * p.open * (.62 - .38 * nl);
    sum += light * p.albedo * bounce / ((far2 + 190.) * (1. + far2 / (reach * reach * 3.)));
    if (nl <= 0.) continue;
    float sent = sentTowards(i, -L, p.place);
    if (sent < .002) continue;
    vec3 lifted = p.place + p.normal * (.05 + far * .012) - uLampPlace[i].xyz;
    float metres = length(lifted), seen = 0.;
    for (int k = 0; k < taps; k++)
      seen += unshadowed(i, lifted / metres, metres, spin * TAPS[k] * uLampAir[i].z, .06 + metres * .012);
    seen /= float(taps);
    if (seen <= 0.) continue;
    vec3 H = normalize(L + p.view);
    float nh = max(0., dot(p.normal, H)), d = nh * nh * (a2 - 1.) + 1.;
    float spread = a2 / (PI * d * d + 1e-5), hidden = .5 / mix(2. * nl * nv, nl + nv, a);
    float fresnel = p.shine + (1. - p.shine) * pow(1. - max(0., dot(L, H)), 5.);
    vec3 surface = p.albedo + min(spread * hidden * fresnel * PI, 24.);
    sum += light * sent * seen * nl / (far2 + size * size) * surface;
  }
  return sum;
}

// Haze along a ray without shadows, in closed form: enough for what the wet floor sees.
vec3 hazeReflected(vec3 from, vec3 d, float metres) {
  vec3 sum = vec3(0.);
  for (int i = 0; i < uLamps; i++) {
    vec3 q = from - uLampPlace[i].xyz;
    float b = dot(q, d), c = dot(q, q) - b * b, size = uLampColour[i].w, reach = uLampAir[i].w;
    float inverse = 1. / sqrt(c + .6 + size * size), shape = uLampShape[i].w;
    float glow = inverse * (atan((metres + b) * inverse) - atan(b * inverse));
    float share = shape < 1. ? 1. / (1. + c / (reach * reach)) : shape < 3. ? .015 : .05 * smoothstep(0., 12., uDoor.z);
    sum += uLampColour[i].rgb * uLampAir[i].y * glow * share * exp(-uExtinction * (max(0., -b) + sqrt(c)));
  }
  return sum;
}
`;
