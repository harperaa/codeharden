import {
  DepthTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  type RenderTargetOptions,
  UnsignedByteType,
  WebGLRenderTarget,
} from "three";

/** What is solid, as seen from one side: its colour, its shape and its depth. */
function solids(width: number, height: number): WebGLRenderTarget {
  const target = new WebGLRenderTarget(width, height, {
    count: 2,
    type: HalfFloatType,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthTexture: new DepthTexture(width, height, FloatType),
  });
  if (target.textures[0]) target.textures[0].type = UnsignedByteType;
  return target;
}

function light(
  width: number,
  height: number,
  options: RenderTargetOptions = {},
): WebGLRenderTarget {
  return new WebGLRenderTarget(width, height, {
    type: HalfFloatType,
    depthBuffer: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    ...options,
  });
}

/** Every picture between the hall and the screen, for one size of the screen. */
export class Targets {
  readonly solid: WebGLRenderTarget;
  readonly solidBelow: WebGLRenderTarget;
  readonly openRough: WebGLRenderTarget;
  readonly open: WebGLRenderTarget;
  readonly reflection: WebGLRenderTarget;
  readonly lit: WebGLRenderTarget;
  readonly hazeRough: WebGLRenderTarget;
  readonly haze: WebGLRenderTarget;
  readonly joined: WebGLRenderTarget;
  /** The bloom's ever smaller pictures, and the same sizes again on the way back up. */
  readonly shrinking: WebGLRenderTarget[] = [];
  readonly growing: WebGLRenderTarget[] = [];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    const exact = { minFilter: NearestFilter, magFilter: NearestFilter } as const;
    this.solid = solids(width, height);
    this.solidBelow = solids(halfWidth, halfHeight);
    this.openRough = light(halfWidth, halfHeight);
    this.open = light(halfWidth, halfHeight);
    this.reflection = light(halfWidth, halfHeight, {
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
    });
    this.lit = light(width, height, exact);
    this.hazeRough = light(halfWidth, halfHeight);
    this.haze = light(halfWidth, halfHeight);
    this.joined = light(width, height);
    let [w, h] = [halfWidth, halfHeight];
    for (let k = 0; k < 6 && Math.min(w, h) > 8; k++) {
      this.shrinking.push(light(w, h));
      this.growing.push(light(w, h));
      [w, h] = [Math.ceil(w / 2), Math.ceil(h / 2)];
    }
  }

  dispose(): void {
    const all = [
      this.solid,
      this.solidBelow,
      this.openRough,
      this.open,
      this.reflection,
      this.lit,
      this.hazeRough,
      this.haze,
      this.joined,
      ...this.shrinking,
      ...this.growing,
    ];
    for (const target of all) {
      target.depthTexture?.dispose();
      target.dispose();
    }
  }
}
