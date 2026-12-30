import {
  AddEquation,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  GLSL3,
  type IUniform,
  Matrix4,
  type Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RawShaderMaterial,
  type ShaderMaterialParameters,
  ZeroFactor,
} from "three";

export type Uniforms = Record<string, IUniform>;

export function program(
  vertexShader: string,
  fragmentShader: string,
  uniforms: Uniforms,
  options: ShaderMaterialParameters = {},
): RawShaderMaterial {
  return new RawShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    glslVersion: GLSL3,
    side: DoubleSide,
    ...options,
  });
}

/** Drawn over a finished picture, which keeps its alpha. `cover`: hides instead of adding light. */
export function onTop({ cover = false } = {}): ShaderMaterialParameters {
  return {
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: CustomBlending,
    blendEquation: AddEquation,
    blendSrc: OneFactor,
    blendDst: cover ? OneMinusSrcAlphaFactor : OneFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
  };
}

/** One triangle that covers the screen. */
export function fullscreenTriangle(): BufferGeometry {
  const corners = new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3);
  return new BufferGeometry().setAttribute("position", corners);
}

/** A mesh that is always drawn: the hall is one room, so there is nothing to leave out. */
export function always<M extends Mesh>(mesh: M): M {
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

/** The hall as it is, and upside down below its floor for the reflection. */
export const upright = () => new Matrix4();
export const mirrored = () => new Matrix4().makeScale(1, -1, 1);
