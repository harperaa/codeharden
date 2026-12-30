import type { CodeDenClient } from "@/lib/api";
import type { LiveActions } from "./ports";
import { isUnreachable } from "./reach";
import {
  type OnlyOne,
  only,
  type ResumeResult,
  resumedLine,
  type Said,
  type StopResult,
  stoppedLine,
} from "./sayings";

/**
 * Stopping and starting every factory from the Den, by the same switches as the full app. The
 * server goes through the projects and remembers which ones the Den stopped, so this page needs to
 * know neither, however old its picture is.
 */
export async function stopFactories(
  client: CodeDenClient,
  how: "drain" | "now",
  projectId: string | null,
): Promise<StopResult> {
  try {
    return { ...(await client.stopDen(how, projectId ?? undefined)), unreachable: false };
  } catch (error) {
    const unreachable = isUnreachable(error);
    const nothing = { halted: 0, inFlight: 0, draining: false, stillRunning: [] };
    return { ...nothing, failed: ["The factory"], unreachable };
  }
}

export async function resumeFactories(
  client: CodeDenClient,
  projectId: string | null,
): Promise<ResumeResult> {
  try {
    return { ...(await client.resumeDen(projectId ?? undefined)), unreachable: false };
  } catch (error) {
    const unreachable = isUnreachable(error);
    return { running: [], paused: [], stayed: [], failed: ["The factory"], unreachable };
  }
}

/**
 * The order in which the switches are thrown. A stop goes out at once, whatever else is under way:
 * it never waits behind a slow "go", and none is ever dropped. Starting again waits for the stops
 * before it, or one still being carried out would undo it. The last thing asked for wins, and only
 * what came of that is said.
 */
export class Switches {
  /** What was asked for last, until a snapshot from after it says how things are. */
  asked: "stop" | "go" | null = null;
  /** Counts what was asked, so an answer knows whether something came after it. */
  private count = 0;
  private underway = 0;
  private readonly stopping = new Set<Promise<unknown>>();

  constructor(
    private readonly actions: Pick<LiveActions, "stop" | "resume" | "refresh">,
    private readonly say: (said: Said) => void,
  ) {}

  /** `one`: only that factory, with what is said about it. */
  async stop(how: "drain" | "now", one: (OnlyOne & { id: string }) | null): Promise<void> {
    await this.ask("stop", async () => {
      const sent = this.actions.stop(how, one?.id ?? null);
      this.stopping.add(sent);
      try {
        return stoppedLine(await sent, one);
      } finally {
        this.stopping.delete(sent);
      }
    });
  }

  async resume(projectId: string | null): Promise<void> {
    await this.ask("go", async (isLatest) => {
      while (this.stopping.size > 0) await Promise.allSettled(this.stopping);
      // A stop came while this waited: there is nothing to start any more.
      return isLatest() ? resumedLine(await this.actions.resume(projectId)) : only("");
    });
  }

  private async ask(
    what: "stop" | "go",
    carryOut: (isLatest: () => boolean) => Promise<Said>,
  ): Promise<void> {
    this.asked = what;
    const mine = ++this.count;
    const isLatest = () => mine === this.count;
    this.underway += 1;
    try {
      const said = await carryOut(isLatest);
      if (isLatest()) this.say(said);
    } finally {
      this.underway -= 1;
      this.actions.refresh();
    }
  }

  /** A snapshot arrived. Once nothing is under way it was read after what was asked. */
  seen(): void {
    if (this.underway === 0) this.asked = null;
  }
}
