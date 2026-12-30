import { ServiceError } from "../errors";
import type { SessionRepo } from "./repo";

/** The session was stopped while it was being started. */
export class StoppedMeanwhile extends ServiceError {
  constructor() {
    super(409, "stopped", "The session was stopped while it was being started");
  }
}

/**
 * The stops of sessions. A session's state belongs to the agent that runs now, so a session is
 * started anew only once a stop of it is over, with everything the end of its last agent sets, and
 * not at all when it is stopped on the way.
 */
export class SessionStops {
  private readonly underWay = new Map<string, Promise<unknown>>();
  private readonly told = new Map<string, number>();

  /** Runs a stop of this session. */
  run<T>(id: string, stop: () => Promise<T>): Promise<T> {
    this.told.set(id, this.count(id) + 1);
    const before = this.underWay.get(id);
    const stopping = stop();
    const over = Promise.allSettled([before, stopping]).then(() => {
      if (this.underWay.get(id) === over) this.underWay.delete(id);
    });
    this.underWay.set(id, over);
    return stopping;
  }

  /** Resolves once no stop of this session is under way, whatever came of it. */
  async over(id: string): Promise<void> {
    while (this.underWay.has(id)) {
      await this.underWay.get(id);
      // Whoever stopped it goes first, with what belongs to the stop, such as archiving it.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Tells, whenever it is asked, whether the session was told to stop since now. */
  watch(id: string): () => boolean {
    const now = this.count(id);
    return () => this.count(id) !== now;
  }

  private count(id: string): number {
    return this.told.get(id) ?? 0;
  }
}

/**
 * The runner said that it doesn't run the session, and told how its last agent ended before that:
 * the session may read `stopped` by now. A new agent is about to be started, so it runs again.
 */
export function runsAnew(
  repo: Pick<SessionRepo, "update">,
  id: string,
  isStopped: () => boolean,
): void {
  if (isStopped()) throw new StoppedMeanwhile();
  repo.update(id, (s) => ({ ...s, status: "running", endedAt: null }));
}
