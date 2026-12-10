import { DashboardHistory } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HistoryEventRow } from "../src/harden/dashboard/deps";
import { inboxMeasure, lastDays } from "../src/harden/dashboard/history";
import {
  createDashboardEnv,
  type DashboardEnv,
  inboxItem,
  pr,
  project,
} from "./support/dashboard-env";

let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

let seq = 0;
const blank: Omit<HistoryEventRow, "seq" | "type" | "ts"> = {
  prProjectId: null,
  prNumber: null,
  prState: null,
  syncedProjectId: null,
  syncedOpen: null,
  inboxId: null,
  inboxKind: null,
  inboxStatus: null,
  inboxProjectId: null,
  inboxPriority: null,
  inboxNotify: null,
};
/** A local time on a day of November 2026. */
const at = (day: number, hour = 10, minute = 0) =>
  new Date(2026, 10, day, hour, minute).toISOString();
const synced = (day: number, open: number[]): HistoryEventRow => ({
  ...blank,
  seq: ++seq,
  type: "github.synced",
  ts: at(day),
  syncedProjectId: "p1",
  syncedOpen: open,
});
const prEvent = (day: number, type: string, number: number, state: string): HistoryEventRow => ({
  ...blank,
  seq: ++seq,
  type,
  ts: at(day, 11),
  prProjectId: "p1",
  prNumber: number,
  prState: state,
});
const inboxEvent = (day: number, id: string, kind: string, status: string): HistoryEventRow => ({
  ...blank,
  seq: ++seq,
  type: status === "open" ? "inbox.created" : "inbox.updated",
  ts: at(day, 12),
  inboxId: id,
  inboxKind: kind,
  inboxStatus: status,
  inboxProjectId: "p1",
  inboxPriority: "normal",
  inboxNotify: "needs_you",
});

const series = (h: DashboardHistory) => h.series.find((s) => s.projectId === "p1");

describe("dashboard trend", () => {
  it("replays the event log by local day, carries quiet days forward, and leaves earlier days as gaps", async () => {
    env.now = new Date(2026, 10, 30, 10, 0);
    env.events.push(
      synced(24, [1, 2]),
      prEvent(25, "pr.opened", 3, "open"),
      inboxEvent(25, "q1", "question", "open"),
      prEvent(26, "pr.merged", 1, "merged"),
      prEvent(26, "pr.opened", 4, "draft"),
      prEvent(26, "pr.closed", 3, "closed"),
      inboxEvent(27, "q1", "question", "resolved"),
      inboxEvent(27, "a1", "approval", "open"),
      inboxEvent(28, "f1", "run_failed", "open"),
    );
    // The live world agrees with the log: today's point comes from it.
    env.prs.set("p1", [pr("p1", 2), pr("p1", 4, { state: "draft" })]);
    env.inbox.push(
      inboxItem("a1", { kind: "approval" }),
      inboxItem("f1", { kind: "run_failed", notify: "needs_you" }),
    );
    const h = DashboardHistory.parse(await env.service.history(7));
    expect(h.days).toEqual([
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
    ]);
    const s = series(h);
    // 24: #1 #2; 25: + #3; 26: #1 merged, #3 closed, #4 a draft (not counted).
    expect(s?.values.openPrs).toEqual([2, 3, 1, 1, 1, 1, 1]);
    // Inbox counts are known from the first inbox event (the 25th) on.
    expect(s?.values.questions).toEqual([null, 1, 1, 0, 0, 0, 0]);
    expect(s?.values.approvals).toEqual([null, 0, 0, 1, 1, 1, 1]);
    expect(s?.values.blockers).toEqual([null, 0, 0, 0, 1, 1, 1]);
    expect(s?.sources).toEqual([
      "derived",
      "derived",
      "derived",
      "derived",
      "derived",
      "derived",
      "snapshot",
    ]);
  });

  it("draws gaps for the past of a project the log knows nothing about; today is live", async () => {
    env.projects.push(project("p2"));
    env.now = new Date(2026, 10, 30, 10, 0);
    const h = await env.service.history(7);
    const p2 = h.series.find((s) => s.projectId === "p2");
    expect(p2?.values.openPrs.slice(0, 6).every((v) => v === null)).toBe(true);
    expect(p2?.sources.slice(0, 6).every((x) => x === "none")).toBe(true);
    expect(p2?.values.openPrs.at(-1)).toBe(0);
    expect(p2?.sources.at(-1)).toBe("snapshot");
  });

  it("continues the replay from where it stopped", async () => {
    env.now = new Date(2026, 10, 30, 10, 0);
    env.events.push(synced(29, [1]));
    env.prs.set("p1", [pr("p1", 1)]);
    expect(series(await env.service.history(7))?.values.openPrs.slice(-2)).toEqual([1, 1]);
    env.events.push(prEvent(30, "pr.opened", 2, "open"));
    env.prs.set("p1", [pr("p1", 1), pr("p1", 2)]);
    expect(series(await env.service.history(7))?.values.openPrs.slice(-2)).toEqual([1, 2]);
  });

  it("records a snapshot at 23:50 for that day and another at 00:05 for the next", async () => {
    env.prs.set("p1", [pr("p1", 1)]);
    env.inbox.push(inboxItem("q", { kind: "question" }));
    env.now = new Date(2026, 10, 29, 23, 50);
    await env.service.rollup();
    env.now = new Date(2026, 10, 29, 23, 58);
    env.inbox.push(inboxItem("a", { kind: "approval" }));
    await env.service.rollup(); // the counts changed: today's snapshot is replaced at once
    env.now = new Date(2026, 10, 30, 0, 5);
    env.inbox.splice(0, 1);
    await env.service.rollup(); // a new day: stored at once, the 29th keeps its last
    const snaps = env.service.store.snapshots();
    expect(snaps.map((s) => [s.day, s.counts.questions, s.counts.approvals])).toEqual([
      ["2026-11-29", 1, 1],
      ["2026-11-30", 0, 1],
    ]);
    const h = await env.service.history(7);
    expect(h.firstSnapshotDay).toBe("2026-11-29");
    expect(series(h)?.sources.slice(-2)).toEqual(["snapshot", "snapshot"]);
    expect(series(h)?.values.openPrs.slice(-2)).toEqual([1, 1]);
    expect(series(h)?.values.openPrs.slice(0, 5)).toEqual([null, null, null, null, null]);
  });

  it("keeps one snapshot a day, the last, rewriting unchanged counts at most every 15 minutes", async () => {
    const writes = () => env.service.store.snapshots()[0]?.at;
    env.now = new Date(2026, 10, 30, 10, 0);
    await env.service.rollup();
    const first = writes();
    env.now = new Date(2026, 10, 30, 10, 10);
    await env.service.rollup(); // nothing changed, within 15 minutes: not written
    expect(writes()).toBe(first);
    env.inbox.push(inboxItem("q", { kind: "question" }));
    env.now = new Date(2026, 10, 30, 10, 11);
    await env.service.rollup(); // changed: written at once
    expect(env.service.store.snapshots().map((s) => s.counts.questions)).toEqual([1]);
    expect(writes()).not.toBe(first);
  });

  it("counts inbox items in the right measure", () => {
    expect(
      inboxMeasure({ inboxKind: "question", inboxNotify: "needs_you", inboxPriority: "normal" }),
    ).toBe("questions");
    expect(
      inboxMeasure({ inboxKind: "run_failed", inboxNotify: "factory", inboxPriority: "normal" }),
    ).toBeNull();
    // A paused loop, a regression: the rollup lists them as blockers, so the trend counts them.
    expect(
      inboxMeasure({ inboxKind: "message", inboxNotify: "failure", inboxPriority: "high" }),
    ).toBe("blockers");
    expect(
      inboxMeasure({ inboxKind: "message", inboxNotify: "factory", inboxPriority: "high" }),
    ).toBeNull();
    expect(
      inboxMeasure({ inboxKind: "triage", inboxNotify: "automation", inboxPriority: "normal" }),
    ).toBe("blockers");
    expect(
      inboxMeasure({
        inboxKind: "automation_result",
        inboxNotify: "automation",
        inboxPriority: "normal",
      }),
    ).toBeNull();
    expect(
      inboxMeasure({ inboxKind: "pr_review", inboxNotify: "needs_you", inboxPriority: "high" }),
    ).toBeNull();
  });

  it("lists local days across a month end", () => {
    expect(lastDays(new Date(2026, 11, 2, 0, 5), 3)).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
  });
});
