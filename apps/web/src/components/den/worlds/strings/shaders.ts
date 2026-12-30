import { NODES } from "./space";

/** How many moments of one exposure are kept for a moving string. */
export const EXPOSURES = 16;
/** The most lights the strings can throw on each other at once. */
export const LIGHTS = 10;
/** Areas where strings fade so that words stay readable: the conversation, a label, a tag. */
export const CLEARINGS = 3;

/**
 * Every string is one ribbon that hugs its line, or everything it swept over while the shutter was
 * open. Light is worked out per point along it, as on a thin round wire.
 */
export const STRING_VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;

layout(location = 0) in vec4 aNear;     // the end beside you; its width
layout(location = 1) in vec4 aFar;      // the end at main; its row of shapes + 1, or 0 at rest
layout(location = 2) in vec4 aSwing;    // which way it swings; its hum
layout(location = 3) in vec4 aBend;     // how it is drawn aside; where along it
layout(location = 4) in vec4 aTint;     // its colour; where that begins (the bridge)
layout(location = 5) in vec4 aLight;    // shine, own light, opacity, how much of it is there yet
layout(location = 6) in vec4 aBody;     // coloured in whole, slack, casts a shadow, ignores clearings
layout(location = 7) in vec3 aBreath;   // light that runs along it: where, how far it reaches, how strong

uniform sampler2D uShapes;
uniform vec2 uView;
uniform vec4 uCamera;                   // the middle of the view, the focal length, the pixel ratio
uniform vec2 uHead;
uniform float uSag, uEdge, uInk, uFocus, uAmbient, uFar, uGlint, uHalo;
uniform vec3 uSteel;
uniform vec4 uLamp;                     // where it stands, how bright
uniform vec3 uLampColor;
uniform float uLampNarrow;
uniform vec4 uRim;
uniform vec3 uRimColor;
uniform float uRimNarrow;
uniform int uLightCount;
uniform vec4 uLights[${LIGHTS}];
uniform vec3 uLightColors[${LIGHTS}];
uniform float uShadowPass;
uniform vec4 uSun;                      // how far a shadow falls per unit of height, softness, strength

flat out int vRow;
flat out float vFree;
out float vAlong, vAcross, vHalf, vSoft, vSwing, vMiddle, vInk, vHalo, vSpread;
out vec3 vColor;

const int NODES = ${NODES};
const int EXPOSURES = ${EXPOSURES};

float tent(float q, float at) {
  return q < at ? q / max(at, 1e-4) : (1. - q) / max(1. - at, 1e-4);
}
vec3 resting(float q) {
  vec3 sag = vec3(0., 1., 0.) * uSag * aBody.y * 4. * q * (1. - q);
  return mix(aNear.xyz, aFar.xyz, q) + aBend.xyz * clamp(tent(q, aBend.w), 0., 1.) + sag;
}
float shapeAt(int node, int row, int moment) {
  return texelFetch(uShapes, ivec2(node, row * EXPOSURES + moment), 0).r;
}
// Bright where the wire's direction is square to the half-way vector.
float gleam(vec3 along, vec3 toEye, vec3 at, vec3 light, float narrow) {
  float t = dot(along, normalize(normalize(light - at) + toEye));
  return pow(max(0., 1. - t * t), narrow);
}

void main() {
  float side = (gl_VertexID & 1) == 1 ? 1. : -1.;
  float q = min(float(gl_VertexID >> 1) / float(NODES - 1), aLight.w);

  // What it swept over during the exposure.
  int row = int(aFar.w + .5) - 1;
  float low = 0., high = 0., slope = 0.;
  if (row >= 0) {
    low = 1e9; high = -1e9;
    int node = int(q * float(NODES - 1) + .5);
    for (int j = 0; j < EXPOSURES; j++) {
      float y = shapeAt(node, row, j);
      low = min(low, y); high = max(high, y);
    }
    float right = shapeAt(min(NODES - 1, node + 1), row, EXPOSURES - 1);
    float left = shapeAt(max(0, node - 1), row, EXPOSURES - 1);
    slope = (right - left) * .5 * float(NODES - 1);
  }
  float middle = (low + high) * .5;
  float swept = (high - low) * .5;

  // Where that is in space, and its direction there.
  float e = .5 / float(NODES - 1);
  float qa = max(0., q - e), qb = min(1., q + e);
  vec3 at = resting(q) + aSwing.xyz * middle;
  vec3 direction = (resting(qb) - resting(qa)) / (qb - qa) + aSwing.xyz * slope;
  float height = uFar - at.z;
  bool shadow = uShadowPass > .5;
  if (shadow) {
    at = vec3(at.xy + uSun.xy * height, uFar);
    direction = vec3(direction.xy - uSun.xy * direction.z, 0.);
  }

  // On screen, with the ribbon's edges square to it.
  float scale = uCamera.z / max(1., uCamera.z + at.z);
  vec2 screen = uCamera.xy + (at.xy - uHead) * scale + uHead;
  vec2 run = direction.xy - (at.xy - uHead) * direction.z / (uCamera.z + at.z);
  vec2 square = normalize(vec2(-run.y, run.x) + 1e-6);
  float facing = dot(aSwing.xy, square);
  vSwing = facing * scale;
  float hum = aSwing.w * 4. * q * (1. - q) * scale;
  float width = aNear.w * scale * (1. + .2 * uInk);
  vHalf = width * .5;
  vSoft = shadow ? uEdge + height * uSun.z : uEdge + abs(at.z) * uFocus + abs(hum);
  float sounding = max(aBody.x, smoothstep(aTint.w - .004, aTint.w + .004, q));
  float paint = max(aBody.x, clamp(aLight.y * 3., 0., 1.) * mix(.45, 1., sounding));
  vSpread = swept * abs(vSwing);
  vHalo = shadow ? 0. : uHalo * paint * scale;
  float reach = vSpread + vHalf + vSoft * 2.2 + 1. + (vHalo > .002 ? 13. * scale : 0.);
  vAcross = side * reach;
  screen += square * vAcross;
  vAlong = q * float(NODES - 1);
  vMiddle = middle;
  vRow = row;
  vFree = aBody.w;
  gl_Position = vec4(screen.x / uView.x * 2. - 1., 1. - screen.y / uView.y * 2., 0., 1.);

  float ending = smoothstep(0., .03, q);
  if (shadow) {
    vInk = uSun.w * aLight.z * aBody.z * ending;
    vColor = vec3(0.);
    return;
  }

  // The room's light on it.
  vec3 along = normalize(direction);
  vec3 toEye = normalize(vec3(uHead, -uCamera.z) - at);
  float lampAway = distance(uLamp.xyz, at) / uCamera.z;
  float lampGleam = gleam(along, toEye, at, uLamp.xyz, uLampNarrow)
    + .2 * gleam(along, toEye, at, uLamp.xyz, uLampNarrow * .06);
  vec3 glints = uLampColor * uLamp.w * lampGleam / (1. + lampAway * lampAway * 1.6)
    + uRimColor * uRim.w * gleam(along, toEye, at, uRim.xyz, uRimNarrow);
  bool isWork = aBody.z > .9;
  vec3 light = mix(uSteel, vec3(1.), uInk) * uAmbient + glints * (isWork ? 1. : uGlint);

  // What the sounding strings throw on this one.
  vec3 thrown = vec3(0.);
  float thrownAmount = 0.;
  for (int j = 0; j < uLightCount; j++) {
    float away = distance(uLights[j].xyz, at) / uCamera.z;
    float amount = uLights[j].w * (.25 + gleam(along, toEye, at, uLights[j].xyz, 7.))
      / (1. + away * away * 46.);
    thrown += uLightColors[j] * amount;
    thrownAmount += amount;
  }
  if (uInk < .5) light += thrown;
  light /= 1. + (.3 + 1.1 * paint) * max(light.r, light.b);
  light *= mix(vec3(1.), aTint.rgb * 1.5, paint);

  // Its own light: strongest at the bridge, more while it moves, thinner the wider it swings.
  float shine = aLight.x;
  float moving = smoothstep(0., 9., vSpread);
  float near = 1. - .42 * smoothstep(aTint.w, 1., q);
  vec3 own = aTint.rgb * sounding * aLight.y * (near + 1.1 * moving)
    * mix(1., .42, smoothstep(26., 120., vSpread));
  float off = (q - aBreath.x) / max(aBreath.y, .004), passing = aBreath.z * exp(-off * off);
  own += mix(aTint.rgb, vec3(1.), .2) * passing;

  if (uInk > .5) {
    // Graphite on paper: more light means more ink here.
    float density = shine * (dot(light, vec3(.34)) + thrownAmount * .8)
      + aLight.y * sounding * (.8 + .5 * near + 1.8 * moving) + passing;
    float tint = clamp(aLight.y * sounding * 1.6, 0., 1.);
    vec3 lit = thrown / max(thrownAmount, 1e-4);
    vColor = mix(uSteel, lit, clamp(thrownAmount * 1.6, 0., .9));
    vColor = mix(vColor, aTint.rgb, max(tint, paint * .92));
    vInk = clamp(density, 0., 1.4) * aLight.z * ending;
  } else {
    vColor = (light * shine + own) * aLight.z * ending;
    vInk = 1.;
  }
}`;

export const STRING_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;

flat in int vRow;
flat in float vFree;
in float vAlong, vAcross, vHalf, vSoft, vSwing, vMiddle, vInk, vHalo, vSpread;
in vec3 vColor;
out vec4 color;

uniform sampler2D uShapes;
uniform vec2 uView;
uniform float uInk, uShadowPass, uPixelRatio;
uniform vec3 uShadowColor;
uniform vec4 uClearings[${CLEARINGS}];  // middle and half size
uniform vec3 uClearingAmounts;
uniform vec2 uTagTurn;                  // the direction the last clearing lies in

const int NODES = ${NODES};
const int EXPOSURES = ${EXPOSURES};

float soft(float x) { return tanh(clamp(1.2 * x / vSoft, -12., 12.)); }
float covered(float d) { return .5 * (soft(d + vHalf) - soft(d - vHalf)); }
float integral(float x) {
  float a = abs(1.2 * x / vSoft);
  return vSoft / 1.2 * (a + log(1. + exp(-2. * a)));
}
// The wire crossed from one place to the next while the shutter was open: how long it was here.
float swept(float d, float from, float to) {
  float way = to - from;
  if (abs(way) < .35 * vSoft) return covered(d - (from + to) * .5);
  float a = d - from, b = d - to;
  return .5 * ((integral(a + vHalf) - integral(b + vHalf))
    - (integral(a - vHalf) - integral(b - vHalf))) / way;
}
float exposed() {
  int node = int(clamp(floor(vAlong), 0., float(NODES - 2)));
  float share = vAlong - float(node), total = 0., from = 0.;
  for (int j = 0; j < EXPOSURES; j++) {
    int line = vRow * EXPOSURES + j;
    float a = texelFetch(uShapes, ivec2(node, line), 0).r;
    float b = texelFetch(uShapes, ivec2(node + 1, line), 0).r;
    float to = (mix(a, b, share) - vMiddle) * vSwing;
    if (j > 0) total += swept(vAcross, from, to);
    from = to;
  }
  return total / float(EXPOSURES - 1);
}
// Strings fade out over this many pixels around a clearing.
float kept(float margin) {
  vec2 px = vec2(gl_FragCoord.x, uView.y * uPixelRatio - gl_FragCoord.y) / uPixelRatio;
  float keep = 1.;
  for (int j = 0; j < ${CLEARINGS}; j++) {
    vec2 d = px - uClearings[j].xy;
    if (j == 2) d = vec2(dot(d, uTagTurn), d.y * uTagTurn.x - d.x * uTagTurn.y);
    vec2 r = abs(d) - uClearings[j].zw;
    float outside = length(max(r, 0.)) + min(max(r.x, r.y), 0.);
    keep *= mix(1. - uClearingAmounts[j] * (1. - vFree), 1., smoothstep(-6., margin, outside));
  }
  return keep;
}

void main() {
  float cover = vRow < 0 ? covered(vAcross) : exposed();
  float keep = uShadowPass > .5 ? mix(1., kept(110.), .85) : kept(22.);
  if (uShadowPass > .5) {
    float a = cover * vInk * keep;
    color = vec4(uShadowColor * a, a);
  } else if (uInk > .5) {
    float a = clamp(cover * vInk, 0., 1.) * keep;
    color = vec4(vColor * a, a);
  } else {
    float halo = vHalo * exp(-max(abs(vAcross) - vSpread, 0.) / 4.5);
    color = vec4(vColor * (cover + halo) * keep, 0.);
  }
}`;

/** Loose wire: the sentence as it is pulled straight, and a string that has snapped. */
export const WIRE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aPiece;    // from, to
layout(location = 1) in vec4 aColor;
uniform vec2 uView;
uniform float uHalf, uEdge;
out vec2 vAt;
flat out vec4 vPiece;
out vec4 vColor;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  vec2 way = aPiece.zw - aPiece.xy;
  float size = length(way);
  way = size > 1e-4 ? way / size : vec2(1., 0.);
  float reach = uHalf + uEdge * 2.2 + .5;
  vAt = (aPiece.xy + aPiece.zw) * .5 + way * corner.x * (size * .5 + reach)
    + vec2(-way.y, way.x) * corner.y * reach;
  vPiece = aPiece;
  vColor = aColor;
  gl_Position = vec4(vAt.x / uView.x * 2. - 1., 1. - vAt.y / uView.y * 2., 0., 1.);
}`;
export const WIRE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
flat in vec4 vPiece;
in vec4 vColor;
out vec4 color;
uniform float uHalf, uEdge, uInk;
void main() {
  vec2 way = vPiece.zw - vPiece.xy, from = vAt - vPiece.xy;
  float t = clamp(dot(from, way) / max(dot(way, way), 1e-5), 0., 1.);
  float away = length(from - way * t);
  float cover = .5 * (tanh(1.2 * (away + uHalf) / uEdge) - tanh(1.2 * (away - uHalf) / uEdge));
  // Drawn with MAX on dark ground and MIN on paper, so that its joints don't add up.
  color = vec4(mix(vec3(uInk), vColor.rgb, cover * vColor.a), 1.);
}`;

/** The bead that shows how far a piece of work has come, and the pin at main. */
export const BEAD_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aBead;     // middle, radius, softness
layout(location = 1) in vec4 aColor;
uniform vec2 uView;
out vec2 vAt;
flat out vec4 vBead;
flat out vec4 vColor;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  vAt = corner * (aBead.z + aBead.w * 2. + 1.5);
  vBead = aBead;
  vColor = aColor;
  vec2 screen = aBead.xy + vAt;
  gl_Position = vec4(screen.x / uView.x * 2. - 1., 1. - screen.y / uView.y * 2., 0., 1.);
}`;
export const BEAD_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
flat in vec4 vBead;
flat in vec4 vColor;
out vec4 color;
uniform vec2 uLamp;
uniform float uInk;
void main() {
  float radius = vBead.z, edge = max(vBead.w, .55);
  float a = (1. - smoothstep(radius - edge * .5, radius + edge, length(vAt))) * vColor.a;
  vec2 n = vAt / max(radius, .01);
  vec3 normal = normalize(vec3(n, sqrt(max(0., 1. - dot(n, n)))));
  float lit = max(0., dot(normal, normalize(vec3(uLamp, .75))));
  float shade = uInk > .5 ? .72 + .28 * (1. - lit) : .5 + .62 * lit;
  color = vec4((vColor.rgb * shade + pow(lit, 26.) * (uInk > .5 ? .5 : .55)) * a, a);
}`;

export const GROUND_VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  gl_Position = vec4(corner, 0., 1.);
}`;
export const GROUND_FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
uniform vec3 uGround, uPool;
uniform vec4 uPoolAt;                   // middle, size, strength
uniform vec2 uView;
uniform float uPixelRatio, uGrain;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, uView.y * uPixelRatio - gl_FragCoord.y) / uPixelRatio;
  float away = length((px - uPoolAt.xy) / uPoolAt.z);
  vec2 cell = floor(gl_FragCoord.xy);
  // Grain, so that a dark gradient has no steps.
  float grain = hash(cell) + hash(cell + 71.3) - 1.;
  vec3 light = mix(uGround, uPool, exp(-away * away * 1.4) * uPoolAt.w);
  color = vec4(light + grain * uGrain, 1.);
}`;
