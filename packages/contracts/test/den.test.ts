import { describe, expect, it } from "vitest";
import { DenResumeResult, DenSnapshot, DenStopRequest, DenStopResult, Settings } from "../src";

describe("the Den", () => {
  it("round-trips a snapshot across projects", () => {
    const snapshot = DenSnapshot.parse({
      now: "2026-12-24T10:12:00.000Z",
      dayStart: "2026-12-23T22:00:00.000Z",
      stopped: false,
      draining: false,
      mergedToday: 9,
      projects: [
        {
          id: "p-1",
          name: "Storefront",
          mode: "dark_factory",
          loopState: "building",
          killSwitch: false,
          stoppedInDen: true,
          drained: false,
          stillRunning: ["s-9"],
          pausedReason: null,
          scout: { phase: "reviewing", areas: ["ux", "docs"], findings: 2 },
          spendToday: { tokens: 1200, usd: 4.2 },
          dailyBudget: { usd: 25 },
        },
      ],
      items: [
        {
          id: "fw-1",
          projectId: "p-1",
          title: "Save a cart and come back to it later",
          type: "feature",
          stage: "building",
          step: "analyze",
          source: "issue",
          issue: null,
          pr: null,
          askedFor: { sessionId: "s-orc", itemId: "i-7", at: "2026-12-24T10:10:00.000Z" },
          attempts: 0,
          activeSessionId: "s-1",
          working: false,
          need: { kind: "answer", label: "Answer the agent's question" },
          reason: null,
          createdAt: "2026-12-24T10:11:00.000Z",
          finishedAt: null,
          trail: [
            {
              step: "queued",
              from: "2026-12-24T10:11:00.000Z",
              to: "2026-12-24T10:11:30.000Z",
              worked: false,
            },
            { step: "analyze", from: "2026-12-24T10:11:30.000Z", to: null, worked: true },
          ],
        },
      ],
    });
    expect(DenSnapshot.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  it("round-trips stopping and starting every factory", () => {
    const stillRunning = [{ id: "p-1", name: "Storefront", sessions: ["s-9"] }];
    const failed = ["Field notes"];
    const stop = { halted: 2, draining: true, inFlight: 3, failed, stillRunning };
    const paused = [{ id: "p-2", name: "Field notes", reason: "daily budget reached" }];
    const stayed = [{ id: "p-3", name: "Atlas" }];
    const resumed = { running: ["Storefront"], paused, stayed, failed: [] };
    const again = (value: unknown) => JSON.parse(JSON.stringify(value));
    expect(DenStopRequest.parse(again({ mode: "drain" }))).toEqual({ mode: "drain" });
    expect(DenStopResult.parse(again(stop))).toEqual(stop);
    expect(DenResumeResult.parse(again(resumed))).toEqual(resumed);
  });

  it("keeps the full app as the home of settings saved before the Den existed", () => {
    expect(Settings.parse({ setup: { completed: true } }).den).toEqual({
      home: "full",
      world: "lights",
      invitedAt: null,
      introducedAt: null,
    });
  });
});
