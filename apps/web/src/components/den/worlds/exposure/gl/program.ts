/** A compiled shader program with the places of its uniforms by name. */
export interface Program {
  handle: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

export function createProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const handle = gl.createProgram();
  const sources: [GLenum, string][] = [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ];
  for (const [type, source] of sources) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("The graphics card gave no shader.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getShaderInfoLog(shader) ?? "A shader did not compile.");
    }
    gl.attachShader(handle, shader);
    gl.deleteShader(shader); // stays alive as long as the program does
  }
  gl.linkProgram(handle);
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(gl.getProgramInfoLog(handle) ?? "A shader program did not link.");
  }
  const uniforms: Program["uniforms"] = {};
  const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(handle, i)?.name.replace("[0]", "");
    if (name) uniforms[name] = gl.getUniformLocation(handle, name);
  }
  return { handle, uniforms } satisfies Program;
}

/** Sets number uniforms by name; one the program does not use is skipped. */
export function setNumbers(
  gl: WebGL2RenderingContext,
  program: Program,
  values: Record<string, number>,
): void {
  for (const [name, value] of Object.entries(values)) {
    const place = program.uniforms[name];
    if (place) gl.uniform1f(place, value);
  }
}
