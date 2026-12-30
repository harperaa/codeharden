import { COMMON, FLAG } from "./common";

/**
 * What everything solid is made of. These programs don't light anything: they write each visible
 * point's colour, roughness, direction and kind once, and `light.ts` lights that picture as often
 * as the lamps change.
 */
export const MATERIALS = /* glsl */ `
uniform sampler2D uNoise;
// vein: where glowing metal is brightest. white: how white-hot it is on top of that.
struct Surface { float albedo; float rough; vec3 normal; float flag; float vein; float white; };

// Seams between plates every few metres, with a row of rivets beside them.
void plates(inout Surface s, vec3 T, vec3 B, vec4 face, float px) {
  vec2 grid = (face.xy + face.zw) / vec2(3.1, 2.6);
  vec2 toSeam = .5 - abs(fract(grid) - .5);
  float width = max(.012, px * .9) / 2.8;
  float seam = max(smoothstep(width, 0., toSeam.x), smoothstep(width, 0., toSeam.y));
  s.albedo *= 1. - .75 * seam * min(1., .03 / px);
  vec2 metres = toSeam * vec2(3.1, 2.6);
  float edge = min(metres.x, metres.y);
  if (edge < .05 || edge > .2) return;
  vec2 rivet = fract((face.xy + face.zw) / .34) - .5;
  float bump = smoothstep(.2, .1, length(rivet)) * smoothstep(.09, .03, px);
  s.normal = normalize(s.normal + (T * rivet.x + B * rivet.y) * bump * 2.4);
}

// Poured concrete: the joints of the formwork, and what ran down it since.
void concrete(inout Surface s, vec2 q, float px) {
  vec2 joint = vec2(abs(mod(q.x, 6.) - 3.), abs(mod(q.y, 3.) - 1.5));
  s.albedo *= 1. - .4 * max(smoothstep(.03 + px, 0., joint.x), smoothstep(.03 + px, 0., joint.y));
  s.albedo *= .6 + .8 * texture(uNoise, vec2(q.x * .11, q.y * .012)).g;
}

// The floor: dull where it is dry, a mirror where water stands.
void wetFloor(inout Surface s, vec3 P, vec3 N, vec4 clouds, vec4 grain, float px) {
  s.flag = ${FLAG.floor}.;
  float wet = smoothstep(.42, .62, clouds.r + (grain.r - .5) * .16);
  s.albedo = mix(.075, .03, wet) * (.7 + .6 * grain.g);
  s.rough = mix(.42, .03, wet);
  vec2 joint = abs(mod(P.xz, 6.) - 3.);
  s.albedo *= 1. - .5 * max(smoothstep(.03 + px, 0., joint.x), smoothstep(.03 + px, 0., joint.y));
  s.normal = normalize(N + vec3(grain.r - .5, 0., grain.g - .5) * mix(.05, .008, wet));
}

// material: see MATERIAL in mesh-builder.ts. face: place on the face, then its half sizes.
// px: how many metres one pixel covers here, so detail stops where it would only shimmer.
Surface surfaceOf(int material, vec3 P, vec3 N, vec3 T, vec4 face, float px) {
  Surface s;
  s.flag = 0.;
  s.vein = 0.;
  s.white = 0.;
  s.normal = N;
  vec3 B = cross(N, T);
  vec2 q = abs(N.y) > .6 ? P.xz : abs(N.x) > .6 ? P.zy : P.xy;
  vec4 clouds = texture(uNoise, q * .021);
  vec4 grain = texture(uNoise, q * .17);
  vec4 brushed = texture(uNoise, q * vec2(.9, .11));
  float shade = .13;
  s.rough = .52;
  if (material == 1) { shade = .085; s.rough = .4; }
  else if (material == 2) { shade = .17; s.rough = .93; }
  else if (material == 5) { shade = .42; s.rough = .28; }
  else if (material == 7) { shade = .07; s.rough = .45; }
  else if (material == 8) { shade = .02; s.rough = .1; }
  else if (material == 9) { shade = .05; s.rough = .7; }
  shade *= .45 + 1.1 * (clouds.r * .6 + grain.g * .4);
  s.rough = clamp(s.rough + (grain.r - .5) * .34, .12, 1.);
  bool metal = material == 0 || material == 1 || material == 7;
  if (metal) {
    shade *= .82 + .36 * brushed.b;
    s.normal = normalize(N + (T * (brushed.b - .5) + B * (grain.g - .5)) * .07);
  }
  s.albedo = shade;
  if (material == 1 && min(face.z, face.w) > 1.2) plates(s, T, B, face, px);
  if (material == 2) concrete(s, q, px);
  if (material == 3) wetFloor(s, P, N, clouds, grain, px);
  // No real edge is sharp: a rounded corner is what catches the light. The floor has none.
  vec2 toEdge = face.zw - abs(face.xy);
  float width = max(material == 2 ? .07 : .035, px * 1.1);
  vec2 corner = smoothstep(vec2(width), vec2(0.), toEdge) * min(1., .5 * min(face.z, face.w) / width + .25);
  if (material != 3) s.normal = normalize(s.normal + T * sign(face.x) * corner.x * .8 + B * sign(face.y) * corner.y * .8);
  return s;
}
`;

export const OUTPUT = /* glsl */ `
layout(location = 0) out vec4 outColour;
layout(location = 1) out vec4 outShape;
// Everything here is a grey, stored as its root so eight bits are enough in the dark.
void write(Surface s, float heat) {
  outColour = vec4(sqrt(s.albedo), s.vein, s.white, s.rough);
  outShape = vec4(s.normal, s.flag + heat);
}
`;
/** Metres one pixel covers at a point, near enough. */
export const PIXEL = "length(vPlace - uEye) * .0011";

export const SOLID_VERTEX = /* glsl */ `
precision highp float;
in vec3 position, aNormal, aTangent;
in vec4 aFace;
in float aMaterial;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix, uMirror;
out vec3 vPlace, vNormal, vTangent;
out vec4 vFace;
flat out int vMaterial;
void main() {
  vec4 place = modelMatrix * vec4(position, 1.);
  mat3 turn = mat3(modelMatrix);
  vPlace = place.xyz;
  vNormal = turn * aNormal;
  vTangent = turn * aTangent;
  vFace = aFace;
  vMaterial = int(aMaterial + .5);
  gl_Position = projectionMatrix * viewMatrix * uMirror * place;
}`;

export const SOLID_FRAGMENT = `${COMMON}${MATERIALS}${OUTPUT}
in vec3 vPlace, vNormal, vTangent;
in vec4 vFace;
flat in int vMaterial;
uniform vec3 uEye;
uniform mat4 uMirror;
void main() {
  // The floor would hide its own reflection.
  if (vMaterial == 3 && uMirror[1][1] < 0.) discard;
  write(surfaceOf(vMaterial, vPlace, normalize(vNormal), normalize(vTangent), vFace, ${PIXEL}), 0.);
}`;

/** What a piece of work is made of. `raw`: 1 rough as cast, 0 machined. `grain`: a place in the block. */
export const METAL = /* glsl */ `
void workMetal(inout Surface s, vec3 grain, vec3 N, vec3 T, float raw) {
  vec4 a = texture(uNoise, grain.xy * .12 + grain.z * .07);
  vec4 b = texture(uNoise, grain.xy * .5 + grain.z * .3);
  s.albedo = mix(.36, .16 * (.5 + a.r), raw);
  s.rough = mix(.24 + .12 * b.r, .8, raw);
  vec3 dents = T * (a.g + b.r - 1.) + cross(N, T) * (a.r + b.g - 1.);
  s.normal = normalize(N + dents * mix(.02, .22, raw));
  s.vein = smoothstep(.3, .75, texture(uNoise, grain.xy * .19 + grain.z * .1).r);
}
`;

/** From raw block to finished mark: the outside follows the first number, the inside the second. */
export const PIECE_PLACE = /* glsl */ `
in vec3 position, aRaw;
in float aMaterial;
in vec4 aPlace, aForm;
vec3 piecePlace() {
  // Below 0 its carriage is still empty: the block is being built on it (see growth.ts).
  if (aForm.x < 0. && aMaterial > 5.5 && aMaterial < 6.5) return aPlace.xyz;
  float inside = step(length(position.xy - vec2(0., 4.11)), 2.35);
  float cut = smoothstep(0., 1., mix(aForm.x, aForm.y, inside));
  vec3 p = vec3(mix(aRaw.xy, position.xy, cut), mix(aRaw.z, position.z, smoothstep(0., 1., aForm.x)));
  float s = sin(aPlace.w), c = cos(aPlace.w);
  return vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x) + aPlace.xyz;
}
`;

export const PIECE_VERTEX = `precision highp float;${PIECE_PLACE}
uniform mat4 viewMatrix, projectionMatrix, uMirror;
out vec3 vPlace, vGrain;
flat out int vMaterial;
flat out vec4 vForm;
void main() {
  vPlace = piecePlace();
  vGrain = mix(aRaw, position, aForm.x) + aForm.w * 37.;
  vMaterial = int(aMaterial + .5);
  vForm = aForm;
  gl_Position = projectionMatrix * viewMatrix * uMirror * vec4(vPlace, 1.);
}`;

export const PIECE_FRAGMENT = `${COMMON}${MATERIALS}${METAL}${OUTPUT}
in vec3 vPlace, vGrain;
flat in int vMaterial;
flat in vec4 vForm;
uniform vec3 uEye;
void main() {
  // The shape changes as it is worked, so its faces are read from the picture itself.
  vec3 N = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
  if (dot(N, uEye - vPlace) < 0.) N = -N;
  vec3 T = normalize(abs(N.y) > .7 ? vec3(1., 0., 0.) : cross(vec3(0., 1., 0.), N));
  bool work = vMaterial == 6;
  Surface s = surfaceOf(work ? 5 : 7, vPlace, N, T, vec4(0., 0., 9., 9.), ${PIXEL});
  if (work) {
    workMetal(s, vGrain, N, T, 1. - vForm.x);
    s.flag = ${FLAG.heated}.;
  }
  write(s, work ? min(.99, vForm.z) : 0.);
}`;

export const SIGN_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
in vec2 uv;
in float aInk;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix, uMirror;
out vec2 vUv;
out vec3 vPlace;
flat out float vInk;
void main() {
  vec4 place = modelMatrix * vec4(position, 1.);
  vPlace = place.xyz;
  vUv = uv;
  vInk = aInk;
  gl_Position = projectionMatrix * viewMatrix * uMirror * place;
}`;

/**
 * Painted words, a little worn, that come up out of the dark. By a third of `vInk` they are there,
 * faint; from there on they only get paler, and shine a little.
 */
export const SIGN_FRAGMENT = `${COMMON}${MATERIALS}${OUTPUT}
in vec2 vUv;
in vec3 vPlace;
flat in float vInk;
uniform sampler2D uWords;
void main() {
  if (dither(gl_FragCoord.xy) >= vInk * 3.) discard;
  float worn = texture(uNoise, vPlace.xy * .09).g * .5 + texture(uNoise, vPlace.xy * .4).r * .5;
  float paint = vPlace.z < -180. ? 1. : smoothstep(.08, .14, worn);
  if (texture(uWords, vUv).r * paint < .5) discard;
  float pale = mix(.24, .62, smoothstep(.33, 1., vInk));
  write(Surface(pale * (.7 + .5 * worn), .7, vec3(0., 0., 1.), ${FLAG.sign}., 0., 0.), min(.99, vInk));
}`;
