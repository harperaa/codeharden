import type { GitHubPrRef, UsageQuery } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { PricedRow } from "../src/services/usage/aggregate";
import * as report from "../src/services/usage/report";
import { atOnce } from "../src/services/usage/slices";

type ReportNames = report.ReportNames;
const buildReport = (...args: Parameters<typeof report.buildReport>) =>
  atOnce(report.buildReport(...args));
const toCsv = (...args: Parameters<typeof report.toCsv>) => atOnce(report.toCsv(...args)).join("");

let turn = 0;
function row(over: Partial<PricedRow>): PricedRow {
  turn++;
  return {
    sessionId: "s1",
    turnId: `t${turn}`,
    projectId: "p1",
    provider: "claude",
    model: "claude-opus-5-5",
    role: "agent",
    source: "user",
    automationId: null,
    inputTokens: 100,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    reportedCostUsd: null,
    costUsd: 1,
    costSource: "estimated",
    unpriced: false,
    ts: "2026-12-10T12:00:00.000Z",
    day: "2026-12-10",
    ...over,
  };
}

const pr = (number: number): GitHubPrRef => ({
  number,
  url: `https://github.com/o/r/pull/${number}`,
  state: "merged",
});

function names(over: Partial<ReportNames> = {}): ReportNames {
  const sessions: Record<string, { title: string; pr: GitHubPrRef | null }> = {
    s1: { title: "Fix login", pr: pr(7) },
    s2: { title: "Same PR, second session", pr: pr(7) },
    s3: { title: "No PR", pr: null },
  };
  return {
    project: (id) => ({ p1: "Shop", p2: "Blog" })[id] ?? null,
    automation: (id) => (id === "a1" ? "Nightly triage" : null),
    session: (id) => sessions[id] ?? null,
    merged: (id) => id === "s1" || id === "s2",
    ...over,
  };
}

const week: UsageQuery = { from: "2026-12-08", to: "2026-12-14" };

describe("buildReport", () => {
  it("totals the range and compares it with the equally long range just before", () => {
    const rows = [
      row({ day: "2026-12-08", costUsd: 2 }),
      row({ day: "2026-12-14", costUsd: 3 }),
      // The week before: 2026-12-01 to 2026-12-07.
      row({ day: "2026-12-01", costUsd: 5 }),
      row({ day: "2026-12-07", costUsd: 7 }),
      // Outside both.
      row({ day: "2026-11-30", costUsd: 100 }),
      row({ day: "2026-12-15", costUsd: 100 }),
    ];
    const r = buildReport(rows, week, "UTC", names(), {});
    expect(r.days).toHaveLength(7);
    expect(r.totals.costUsd).toBe(5);
    expect(r.totals.turns).toBe(2);
    expect(r.previousTotals.costUsd).toBe(12);
    expect(r.timezone).toBe("UTC");
  });

  it("applies the query's filters to the previous range too", () => {
    const rows = [
      row({ day: "2026-12-10", costUsd: 1, provider: "claude" }),
      row({ day: "2026-12-10", costUsd: 4, provider: "codex" }),
      row({ day: "2026-12-03", costUsd: 2, provider: "claude" }),
      row({ day: "2026-12-03", costUsd: 8, provider: "codex" }),
    ];
    const r = buildReport(rows, { ...week, provider: "codex" }, "UTC", names(), {});
    expect(r.totals.costUsd).toBe(4);
    expect(r.previousTotals.costUsd).toBe(8);
  });

  it("splits spend into manual, automation and factory, and per automation", () => {
    const rows = [
      row({ costUsd: 1, source: "user" }),
      row({ costUsd: 2, source: "pm" }),
      row({ sessionId: "s2", costUsd: 3, source: "automation", automationId: "a1" }),
      row({ sessionId: "s3", costUsd: 0.5, source: "automation", automationId: "a1" }),
      row({ sessionId: "s4", costUsd: 6, source: "automation", automationId: "gone" }),
      row({ sessionId: "s5", costUsd: 4, source: "factory" }),
    ];
    const r = buildReport(rows, week, "UTC", names(), {});
    expect(r.automations).toEqual({
      manualCostUsd: 3,
      automationCostUsd: 9.5,
      factoryCostUsd: 4,
      byAutomation: [
        { automationId: "gone", name: "gone", costUsd: 6, sessions: 1 },
        { automationId: "a1", name: "Nightly triage", costUsd: 3.5, sessions: 2 },
      ],
    });
  });

  it("averages per session and per merged PR, counting a PR shared by sessions once", () => {
    const rows = [
      row({ sessionId: "s1", costUsd: 3 }),
      row({ sessionId: "s2", costUsd: 5 }),
      row({ sessionId: "s3", costUsd: 4 }),
    ];
    const r = buildReport(rows, week, "UTC", names(), {});
    expect(r.averages).toEqual({ perSessionUsd: 4, perMergedPrUsd: 8, mergedPrs: 1 });
  });

  it("has no averages with no sessions or no merged PRs", () => {
    expect(buildReport([], week, "UTC", names(), {}).averages).toEqual({
      perSessionUsd: null,
      perMergedPrUsd: null,
      mergedPrs: 0,
    });
    const r = buildReport([row({ sessionId: "s3" })], week, "UTC", names(), {});
    expect(r.averages.perMergedPrUsd).toBeNull();
  });

  it("counts a merged session without a PR on its own", () => {
    const n = names({ merged: () => true });
    const rows = [row({ sessionId: "s3", costUsd: 2 }), row({ sessionId: "s1", costUsd: 4 })];
    expect(buildReport(rows, week, "UTC", n, {}).averages).toMatchObject({
      perMergedPrUsd: 3,
      mergedPrs: 2,
    });
  });

  it("ranks sessions by cost with their titles, projects and PRs, at most 25", () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row({ sessionId: `x${i}`, costUsd: i, projectId: i % 2 ? "p2" : null }),
    );
    rows.push(row({ sessionId: "s1", costUsd: 100, ts: "2026-12-11T00:00:00.000Z" }));
    rows.push(row({ sessionId: "s1", costUsd: 1, ts: "2026-12-12T00:00:00.000Z" }));
    const r = buildReport(rows, week, "UTC", names(), {});
    expect(r.topSessions).toHaveLength(25);
    expect(r.topSessions[0]).toMatchObject({
      sessionId: "s1",
      title: "Fix login",
      projectName: "Shop",
      costUsd: 101,
      turns: 2,
      lastAt: "2026-12-12T00:00:00.000Z",
      pr: pr(7),
    });
    // A session the names don't know keeps its id as its title and no PR.
    expect(r.topSessions[1]).toMatchObject({
      sessionId: "x29",
      title: "x29",
      projectName: "Blog",
      pr: null,
    });
    expect(r.topSessions.find((s) => s.sessionId === "x28")?.projectName).toBeNull();
  });

  it("labels series and reports billing for the providers in the range only", () => {
    const rows = [
      row({ provider: "claude", projectId: "p1", role: "pm", source: "automation" }),
      row({ provider: "codex", projectId: null, role: "agent", source: "factory" }),
      row({ provider: "cursor", projectId: "deleted" }),
    ];
    const r = buildReport(rows, week, "UTC", names(), { claude: "subscription", fake: "api" });
    const labels = (dim: keyof typeof r.series) => r.series[dim].map((s) => s.label).sort();
    expect(labels("provider")).toEqual(["Claude", "Codex", "Cursor"]);
    expect(labels("project")).toEqual(["Deleted project", "No project", "Shop"]);
    expect(labels("role")).toEqual(["Agent", "Project manager"]);
    expect(labels("source")).toEqual(["Automations", "Factory", "You"]);
    expect(r.billing).toEqual({ claude: "subscription", codex: "unknown", cursor: "unknown" });
  });
});

describe("toCsv", () => {
  it("writes a header and one line per turn in range, oldest first, with CRLF endings", () => {
    const rows = [
      row({ turnId: "late", ts: "2026-12-12T00:00:00.000Z", day: "2026-12-12" }),
      row({ turnId: "early", ts: "2026-12-09T00:00:00.000Z", day: "2026-12-09", costUsd: 0.5 }),
      row({ turnId: "outside", day: "2026-12-20" }),
    ];
    const csv = toCsv(rows, week, names());
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(
      "timestamp,day,session_id,turn_id,project_id,project,provider,model,role,source,automation_id,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,cost_usd,cost_source",
    );
    expect(lines[1]).toBe(
      "2026-12-09T00:00:00.000Z,2026-12-09,s1,early,p1,Shop,claude,claude-opus-5-5,agent,user,,100,10,0,0,0,0.500000,estimated",
    );
    expect(lines[2]).toContain(",late,");
    expect(lines).toHaveLength(4);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("quotes cells with commas, quotes or line breaks, and leaves empty cells for nulls", () => {
    const n = names({ project: () => 'Shop, "new"\nfront' });
    const csv = toCsv([row({ model: "a,b" })], week, n);
    const line = csv.split("\r\n").slice(1).join("\r\n");
    expect(line).toContain(',"Shop, ""new""\nfront",');
    expect(line).toContain(',"a,b",');
    const noProject = toCsv([row({ projectId: null })], week, names()).split("\r\n")[1];
    expect(noProject).toContain(",s1,t");
    expect(noProject?.split(",")[4]).toBe("");
    expect(noProject?.split(",")[5]).toBe("");
  });

  it("writes only the header when nothing is in range", () => {
    expect(toCsv([], week, names()).split("\r\n")).toHaveLength(2);
  });
});
