import { describe, expect, it } from "vitest";
import {
  DASHBOARD_LOCAL_ONLY_ACTIONS,
  DASHBOARD_MODEL_BAND,
  DashboardActionRequest,
  DashboardCount,
  DashboardHistory,
  DashboardHistoryQuery,
  type DashboardItem,
  DashboardRollup,
  DashboardScore,
  DashboardSettings,
  dashboardBand,
  dashboardBandWord,
  dashboardStatsOf,
} from "../src/index";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const at = "2026-11-30T10:00:00.000Z";

const score = (value: number): DashboardScore => ({
  value,
  base: value,
  modelDelta: 0,
  factors: [{ id: "checks_passed", label: "6 of 6 checks passed", points: 25 }],
  caps: [{ id: "failing", label: "A check failed", limit: 20, applied: false }],
  modelNote: null,
});

function sampleItem(patch: Partial<DashboardItem> = {}): DashboardItem {
  return {
    id: "pr:p1:42",
    kind: "pull_request",
    projectId: "p1",
    title: "Fix token refresh race",
    priority: "normal",
    needsYou: true,
    state: "ready",
    need: "Review and merge PR #42",
    createdAt: at,
    updatedAt: at,
    pr: {
      number: 42,
      url: "https://github.com/acme/api/pull/42",
      headSha: "a".repeat(40),
      headBranch: "fix/race",
      baseBranch: "main",
      author: "dev",
      draft: false,
      checks: { total: 7, passed: 6, failed: 0, pending: 0, skipped: 1 },
      failingChecks: [],
      reviewDecision: "approved",
      approvals: 1,
      mergeable: "mergeable",
      additions: 100,
      deletions: 20,
      changedFiles: 3,
      sensitive: [],
      protectedPaths: [],
      openedAt: at,
      mergeMethod: "merge",
      fingerprint: "f".repeat(32),
    },
    note: null,
    links: [{ kind: "pr", label: "PR #42", url: "https://github.com/acme/api/pull/42" }],
    actions: [{ kind: "merge", label: "Merge", primary: true, confirm: true }],
    question: null,
    recommendation: null,
    assessment: {
      confidence: score(95),
      risk: score(20),
      summary: {
        source: "facts",
        text: "PR #42 is ready.",
        objective: "Fix the race.",
        impact: "Token refresh.",
        risk: "Low.",
        confidence: "All checks passed.",
        concerns: "None known.",
      },
      head: "a".repeat(40),
      computedAt: at,
    },
    pending: false,
    refs: {
      inboxItemId: null,
      factoryItemId: null,
      sessionId: null,
      issueNumber: null,
      specVersion: null,
    },
    ...patch,
  };
}

describe("dashboard contracts", () => {
  it("round-trips a rollup", () => {
    const rollup = {
      generatedAt: at,
      projects: [
        {
          projectId: "p1",
          name: "acme-api",
          stats: {
            running: 2,
            openPrs: 1,
            ready: 1,
            failing: 0,
            blockers: 0,
            questions: 0,
            approvals: 0,
            failures: 0,
            needsYou: 1,
            held: 0,
            issues: 1,
          },
          issues: [
            {
              number: 7,
              title: "Retry webhooks",
              url: "https://github.com/acme/api/issues/7",
              updatedAt: at,
            },
          ],
        },
      ],
      items: [
        sampleItem(),
        sampleItem({
          id: "pr:p1:43",
          actions: [{ kind: "merge", label: "Merge…", primary: true, confirm: true }],
          mergeAcknowledgements: [
            {
              id: "protected_files",
              reason: "Changes 2 protected or sensitive files.",
              confirm: "I reviewed the changes to these 2 files",
              files: [
                { path: ".github/workflows/ci.yml", why: ["protected", "CI and release"] },
                { path: ".github/workflows/***.yml", why: ["protected"], hidden: true },
              ],
            },
            {
              id: "untrusted_author",
              reason: "The author, dev, is not on the project's trusted list.",
              confirm: "I trust dev for this change",
            },
          ],
        }),
        sampleItem({ id: "pr:p1:44", filesReading: { lastReadAt: at } }),
        sampleItem({ id: "pr:p1:45", filesReading: { lastReadAt: null } }),
        sampleItem({
          id: "sandbox-hold:s1",
          kind: "security_hold",
          state: "held",
          pr: null,
          note: "Revoke link is done on the computer running the app, not from this device.",
          links: [{ kind: "settings", label: "Settings › Sandboxes", to: "/settings/sandboxes" }],
          actions: [{ kind: "open", label: "Open", primary: true, confirm: false }],
        }),
      ],
      summaries: { enabled: true, usedToday: 3, dailyCap: 40, model: "available" },
      storage: { ok: true, message: null },
    };
    expect(roundTrip(DashboardRollup, rollup)).toEqual(rollup);
    // The Dev preview's flag: only ever `true`, absent in a normal install.
    const dev = { ...rollup, devPreview: true };
    expect(roundTrip(DashboardRollup, dev)).toEqual(dev);
    expect(() => DashboardRollup.parse({ ...rollup, devPreview: false })).toThrow();
  });

  it("keeps Blockers within Needs you, and held issues and specs as Held", () => {
    expect(dashboardStatsOf({ kind: "held_issue", state: "held", needsYou: false })).toEqual([
      "held",
    ]);
    expect(dashboardStatsOf({ kind: "spec", state: "waiting", needsYou: true })).toEqual([
      "held",
      "needsYou",
    ]);
    expect(
      dashboardStatsOf({ kind: "sandbox_must_stop", state: "in_progress", needsYou: false }),
    ).toEqual([]);
  });

  it("counts the cloud sandboxes' rows as blockers, and a public link as none", () => {
    for (const kind of [
      "security_hold",
      "sandbox_must_stop",
      "sandbox_kept",
      "sandbox_spending",
    ] as const) {
      expect(dashboardStatsOf({ kind, state: "held", needsYou: true })).toEqual([
        "blockers",
        "needsYou",
      ]);
    }
    expect(
      dashboardStatsOf({ kind: "public_link", state: "in_progress", needsYou: false }),
    ).toEqual([]);
    expect(DASHBOARD_LOCAL_ONLY_ACTIONS).toEqual(["revoke_link"]);
  });

  it("round-trips the count, an action request and the settings, with defaults", () => {
    expect(roundTrip(DashboardCount, { needsYou: 3, total: 7 })).toEqual({ needsYou: 3, total: 7 });
    const req = { itemId: "pr:p1:42", action: "merge", head: "a".repeat(40), seen: "f".repeat(32) };
    expect(roundTrip(DashboardActionRequest, req)).toEqual(req);
    const acked = { ...req, acknowledged: ["protected_files", "untrusted_author"] };
    // The per-rule ids are gone: protected and sensitive files are one acknowledgement.
    expect(() =>
      DashboardActionRequest.parse({ ...req, acknowledged: ["protected_paths"] }),
    ).toThrow();
    expect(roundTrip(DashboardActionRequest, acked)).toEqual(acked);
    // Only the known reasons can be acknowledged; a cut-short list is a block now, never a reason.
    expect(() => DashboardActionRequest.parse({ ...req, acknowledged: ["anything"] })).toThrow();
    expect(() =>
      DashboardActionRequest.parse({ ...req, acknowledged: ["files_truncated"] }),
    ).toThrow();
    expect(DashboardSettings.parse({})).toEqual({ summaries: { enabled: true, dailyCap: 40 } });
    expect(() => DashboardSettings.parse({ summaries: { dailyCap: 501 } })).toThrow();
  });

  it("round-trips history with gaps", () => {
    const history = {
      days: ["2026-11-29", "2026-11-30"],
      series: [
        {
          projectId: "p1",
          values: {
            openPrs: [null, 2],
            issues: [null, 4],
            blockers: [null, 0],
            questions: [null, 1],
            approvals: [null, 0],
          },
          sources: ["none", "snapshot"],
        },
      ],
      firstSnapshotDay: "2026-11-30",
      generatedAt: at,
    };
    expect(roundTrip(DashboardHistory, history)).toEqual(history);
    expect(DashboardHistoryQuery.parse({})).toEqual({ days: 30 });
    expect(DashboardHistoryQuery.parse({ days: "7" })).toEqual({ days: 7 });
    expect(() => DashboardHistoryQuery.parse({ days: "8" })).toThrow();
  });

  it("keeps the model's delta inside its band", () => {
    expect(() =>
      DashboardScore.parse({ ...score(50), modelDelta: DASHBOARD_MODEL_BAND + 1 }),
    ).toThrow();
    expect(() => DashboardScore.parse({ ...score(101) })).toThrow();
  });
});

describe("dashboardBand", () => {
  it("bands risk from blue (low) to red (high) at 20-point steps", () => {
    const cases: Array<[number, string]> = [
      [0, "blue"],
      [19, "blue"],
      [20, "green"],
      [39, "green"],
      [40, "yellow"],
      [59, "yellow"],
      [60, "orange"],
      [79, "orange"],
      [80, "red"],
      [100, "red"],
    ];
    for (const [value, band] of cases)
      expect([value, dashboardBand("risk", value)]).toEqual([value, band]);
  });

  it("bands confidence the other way: high is blue, low is red", () => {
    const cases: Array<[number, string]> = [
      [100, "blue"],
      [80, "blue"],
      [79, "green"],
      [60, "green"],
      [59, "yellow"],
      [40, "yellow"],
      [39, "orange"],
      [20, "orange"],
      [19, "red"],
      [0, "red"],
    ];
    for (const [value, band] of cases) {
      expect([value, dashboardBand("confidence", value)]).toEqual([value, band]);
    }
  });

  it("says it in words too", () => {
    expect(dashboardBandWord("risk", 10)).toBe("Low risk");
    expect(dashboardBandWord("risk", 90)).toBe("Very high risk");
    expect(dashboardBandWord("confidence", 95)).toBe("Confident");
    expect(dashboardBandWord("confidence", 5)).toBe("Not confident");
  });
});
