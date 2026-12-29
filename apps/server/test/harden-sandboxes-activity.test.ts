import type { Session } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  type ActivityInput,
  activityOf,
  stopDecision,
} from "../src/harden/sandboxes/lifecycle-activity";

/**
 * The review fixes (I2): what keeps a cloud sandbox running, from the server's own state. At the
 * spending cap only a turn that is actually running does; a runner's own claim never extends
 * spending past the cap, and below it only counts as waiting, bounded by the waiting stop.
 */

const MIN = 60_000;
const settings = { idleStopMinutes: 15, waitingStopMinutes: 60 };
const nothing: ActivityInput = {
  status: "idle",
  delivering: false,
  viewers: 0,
  previewRunning: false,
  runnerTerminals: false,
};
const with_ = (over: Partial<ActivityInput>) => activityOf({ ...nothing, ...over });
const at = (status: Session["status"]) => with_({ status });

describe("a sandbox's activity", () => {
  it("is a turn only for the server's own running status or a message on its way", () => {
    expect(at("running")).toBe("turn");
    expect(at("starting")).toBe("turn");
    expect(with_({ delivering: true })).toBe("turn");
    expect(at("waiting")).toBe("held");
    expect(with_({ runnerTerminals: true })).toBe("held");
    expect(with_({ viewers: 1 })).toBe("work");
    expect(with_({ previewRunning: true })).toBe("preview");
    expect(at("idle")).toBeNull();
  });
});

describe("the stop decision", () => {
  const decide = (activity: ReturnType<typeof activityOf>, atCap: boolean, idleMs = 0) =>
    stopDecision({ activity, atCap, idleMs, settings });

  it("at the cap: everything but a running turn stops at once", () => {
    expect(decide("turn", true)).toBeNull();
    for (const activity of ["work", "preview", "held", null] as const) {
      expect(decide(activity, true)).toBe("spending_stop");
    }
    // A runner that claims a terminal is open forever: still stopped at the cap.
    expect(decide(with_({ runnerTerminals: true }), true)).toBe("spending_stop");
    // Waiting on a person: stopped at the cap.
    expect(decide(at("waiting"), true)).toBe("spending_stop");
  });

  it("below the cap: waiting lasts the waiting stop, nothing lasts the idle stop", () => {
    expect(decide("held", false, 59 * MIN)).toBeNull();
    expect(decide("held", false, 60 * MIN)).toBe("waiting_stop");
    expect(decide(null, false, 14 * MIN)).toBeNull();
    expect(decide(null, false, 15 * MIN)).toBe("idle_stop");
    for (const activity of ["turn", "work", "preview"] as const) {
      expect(decide(activity, false, 24 * 60 * MIN)).toBeNull();
    }
  });

  it("never stops a waiting sandbox before the idle stop, whatever the waiting stop", () => {
    const short = { idleStopMinutes: 30, waitingStopMinutes: 5 };
    expect(
      stopDecision({ activity: "held", atCap: false, idleMs: 20 * MIN, settings: short }),
    ).toBe(null);
    expect(
      stopDecision({ activity: "held", atCap: false, idleMs: 30 * MIN, settings: short }),
    ).toBe("waiting_stop");
  });
});
