import type { CloudBackendId, HardenPrepareStatus } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";

const MAX_LINES = 100;

/**
 * A backend's runner image preparation as the Sandboxes page shows it (§5.4): its progress
 * lines and outcome, kept in memory. Every preparation goes through it (the page's button and a
 * session's first start alike), and two at once share one.
 */
export class PrepareTracker {
  private status: HardenPrepareStatus;
  private current: Promise<{ image: string }> | null = null;

  constructor(
    backend: CloudBackendId,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.status = {
      backend,
      state: "idle",
      lines: [],
      startedAt: null,
      finishedAt: null,
      error: null,
      image: null,
    };
  }

  view(): HardenPrepareStatus {
    return { ...this.status, lines: [...this.status.lines] };
  }

  /** Run `work`, recording its lines (`line`, passed to it) and its outcome. */
  run(work: (line: (text: string) => void) => Promise<{ image: string }>) {
    if (this.current) return this.current;
    const at = () => new Date(this.now()).toISOString();
    this.status = {
      ...this.status,
      state: "running",
      lines: [],
      startedAt: at(),
      finishedAt: null,
      error: null,
    };
    const line = (text: string) => {
      const shown = text.replace(/\s+/g, " ").trim().slice(0, 300);
      if (!shown) return;
      this.status.lines = [...this.status.lines, shown].slice(-MAX_LINES);
    };
    this.current = work(line)
      .then((made) => {
        this.status = { ...this.status, state: "done", finishedAt: at(), image: made.image };
        return made;
      })
      .catch((error: unknown) => {
        this.status = {
          ...this.status,
          state: "failed",
          finishedAt: at(),
          error: errorMessage(error).slice(0, 1000),
        };
        throw error;
      })
      .finally(() => {
        this.current = null;
      });
    return this.current;
  }
}
