import { GLSL } from "./ground-glsl";

/**
 * Lights (`LightList`): a point, or a streak from one place to another.
 * Attributes: `aPlace` (from, to), `aColor`, `aLook` (size, halo, reach, taper).
 */
export const LIGHT_VERTEX = `${GLSL}
layout(location = 0) in vec4 aPlace;
layout(location = 1) in vec4 aColor;
layout(location = 2) in vec4 aLook;
uniform vec2 uSize;
flat out vec4 vPlace, vColor, vLook;

void main() {
  vec2 way = aPlace.zw - aPlace.xy;
  float distance = length(way);
  vec2 ahead = distance > 0.001 ? way / distance : vec2(1.0, 0.0);
  vec2 aside = vec2(-ahead.y, ahead.x);
  float room = aLook.x * 3.2 + (aLook.y > 0.0 ? aLook.z * 4.0 : 0.0) + 1.0;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = mix(aPlace.xy - ahead * room, aPlace.zw + ahead * room, corner.x);
  p += aside * (corner.y * 2.0 - 1.0) * room;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
  vPlace = aPlace;
  vColor = aColor;
  vLook = aLook;
}`;

export const LIGHT_FRAGMENT = `${GLSL}
uniform vec2 uSize;
uniform float uRatio;
flat in vec4 vPlace, vColor, vLook;
out vec4 exposure;

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uRatio - gl_FragCoord.y) / uRatio;
  vec2 way = vPlace.zw - vPlace.xy;
  float squaredLength = dot(way, way);
  float along = squaredLength > 1e-6
    ? clamp(dot(p - vPlace.xy, way) / squaredLength, 0.0, 1.0)
    : 1.0;
  vec2 off = p - vPlace.xy - way * along;
  float squared = dot(off, off);
  float size = max(vLook.x, 0.62 / uRatio);
  float light = exp(-squared / (2.0 * size * size));
  if (vLook.y > 0.0) {
    float reach = vLook.z;
    float fade = clamp(1.0 - squared / (16.0 * reach * reach), 0.0, 1.0);
    light += vLook.y * exp(-sqrt(squared) / reach) * fade * fade;
  }
  if (vLook.w > 0.0) light *= pow(along, vLook.w);
  exposure = vec4(vColor.rgb * light, 0.0);
}`;
