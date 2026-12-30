/** Pictures whose cost isn't known yet: the card answers a few pictures later. */
const MOST_WAITING = 4;

/**
 * What a picture costs the graphics card, in milliseconds, as the card itself measures it. The time
 * between two pictures says little about that: the page may have been busy, or its window covered.
 */
export class DrawCost {
  private readonly timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly waiting: WebGLQuery[] = [];
  private measuring = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  }

  /** Some browsers don't let a page measure it. */
  get isKnown(): boolean {
    return this.timer !== null;
  }

  begin(): void {
    const { gl, timer, waiting } = this;
    if (!timer || waiting.length >= MOST_WAITING) return;
    const query = gl.createQuery();
    if (!query) return;
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    waiting.push(query);
    this.measuring = true;
  }

  end(): void {
    if (this.timer && this.measuring) this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
    this.measuring = false;
  }

  /** What the pictures cost that the card has answered for since the last time. */
  *read(): Generator<number> {
    const { gl, timer, waiting } = this;
    if (!timer) return;
    const isWorthless = gl.getParameter(timer.GPU_DISJOINT_EXT);
    while (waiting[0] && gl.getQueryParameter(waiting[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = waiting.shift() as WebGLQuery;
      if (!isWorthless) yield gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(query);
    }
  }
}
