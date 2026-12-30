import { COMMON } from "./common";
import { PIECE_PLACE } from "./surface";

/** How far everything is from a lamp, in every direction: what its shadows are made of. */
export const SOLID_DISTANCE_VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
out vec3 vPlace;
void main() {
  vec4 place = modelMatrix * vec4(position, 1.);
  vPlace = place.xyz;
  gl_Position = projectionMatrix * viewMatrix * place;
}`;

export const PIECE_DISTANCE_VERTEX = `precision highp float;${PIECE_PLACE}
uniform mat4 viewMatrix, projectionMatrix;
out vec3 vPlace;
void main() {
  vPlace = piecePlace();
  gl_Position = projectionMatrix * viewMatrix * vec4(vPlace, 1.);
}`;

export const DISTANCE_FRAGMENT = `${COMMON}
in vec3 vPlace;
uniform vec3 uLampAt;
out vec4 outDistance;
void main() { outDistance = vec4(encodeDistance(length(vPlace - uLampAt)), 0., 0., 1.); }`;

/** Lays the six sides of a lamp's view out on its tile of the shadow atlas. */
export const UNFOLD_FRAGMENT = `${COMMON}
in vec2 vUv;
uniform samplerCube uSides;
out vec4 outUnused;
void main() {
  gl_FragDepth = texture(uSides, fromOctahedron(vUv)).r;
  outUnused = vec4(1.);
}`;

/** The same for the light behind the great door, which only looks one way. */
export const COPY_FRAGMENT = `${COMMON}
in vec2 vUv;
uniform sampler2D uView;
out vec4 outUnused;
void main() {
  gl_FragDepth = texture(uView, vUv).r;
  outUnused = vec4(1.);
}`;
