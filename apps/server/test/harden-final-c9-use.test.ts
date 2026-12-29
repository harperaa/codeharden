import { type DevPreviewConfig, defaultDevPreviewLimits } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { activityOf, stopDecision } from "../src/harden/sandboxes/lifecycle-activity";
import { PREVIEW_USE_WINDOW_MS, SandboxPreviews } from "../src/services/dev-preview/sandbox-port";
import { ScriptedPreviewRunner, state } from "./support/sandbox-preview-env";

/**
 * The final review of cloud sandboxes, I-D: a dev preview that merely runs no longer keeps its
 * sandbox awake. It counts as in use only while the server holds a public link for it and that
 * link's gate passed a request on within about a minute (the runner's report, never trusted for
 * more than that); a person in the session's browser panel is a viewer of its own.
 */

const SETTINGS: DevPreviewConfig = {
  command: "run-dev --port {port}",
  prepareCommand: null,
  portVars: ["PORT"],
  urlFrom: "port",
  urlPattern: null,
  pmEnabled: false,
  confirmedAt: "2026-11-29T10:00:00.000Z",
  baseBranch: null,
};

function setup(linked: { value: boolean }) {
  let clock = 1_000_000;
  const runner = new ScriptedPreviewRunner();
  const previews = new SandboxPreviews({
    port: {
      of: () => ({ label: "Scripted sandboxes" }),
      runner: () => runner,
      wake: () => undefined,
      linked: () => linked.value,
    },
    limits: defaultDevPreviewLimits,
    reserved: () => new Set(),
    now: () => clock,
    pollEveryMs: 0,
    unreachableMs: 60_000,
  });
  const preview = previews.make(
    { key: "session:s1", kind: "session", projectId: "p1", sessionId: "s1", cwd: "/ws/s1" },
    { label: "Scripted sandboxes" },
  );
  return {
    runner,
    previews,
    preview,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("a sandbox preview counts as in use only when someone uses it (I-D)", () => {
  it("running alone is not use; a request through its link lately is; then it isn't again", async () => {
    const linked = { value: true };
    const { runner, previews, preview, advance } = setup(linked);
    let idle: number | null = null;
    runner.onStatus = (run) =>
      state(run, {
        status: "running",
        url: `http://localhost:${preview.ports[0]}/`,
        gateIdleMs: idle,
      });
    await preview.start(SETTINGS, []);
    await preview.poll();
    expect(preview.status).toBe("running");
    // Running, a link open, nobody through it yet: not in use.
    expect(previews.inUse(preview)).toBe(false);

    idle = 2_000;
    await preview.poll();
    expect(previews.inUse(preview)).toBe(true);
    advance(PREVIEW_USE_WINDOW_MS - 3_000);
    expect(previews.inUse(preview)).toBe(true);
    advance(2_000);
    expect(previews.inUse(preview)).toBe(false);

    // The runner says it was used, but the server holds no link: the claim counts for nothing.
    idle = 0;
    await preview.poll();
    linked.value = false;
    expect(previews.inUse(preview)).toBe(false);
  });

  it("a preview nobody uses lets the idle stop come; one in use keeps the clock at zero", () => {
    const settings = { idleStopMinutes: 5, waitingStopMinutes: 5 };
    const unused = activityOf({
      status: "idle",
      delivering: false,
      viewers: 0,
      previewRunning: false,
      runnerTerminals: false,
    });
    expect(stopDecision({ activity: unused, atCap: false, idleMs: 5 * 60_000, settings })).toBe(
      "idle_stop",
    );
    const used = activityOf({
      status: "idle",
      delivering: false,
      viewers: 0,
      previewRunning: true,
      runnerTerminals: false,
    });
    expect(
      stopDecision({ activity: used, atCap: false, idleMs: 60 * 60_000, settings }),
    ).toBeNull();
    // At the spending cap, use of a preview keeps nothing running.
    expect(stopDecision({ activity: used, atCap: true, idleMs: 0, settings })).toBe(
      "spending_stop",
    );
  });
});
