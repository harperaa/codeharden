import type {
  DashboardHistory,
  DashboardHistoryDays,
  DashboardItem,
  DashboardMeasure,
  DashboardRollup,
  DashboardSeries,
} from "@codeden/contracts";
import {
  DASHBOARD_NO_PROJECT,
  DASHBOARD_NO_PROJECT_NAME,
  dashboardStatsOf,
} from "@codeden/contracts";
import { richItems } from "./harden-dashboard-items";
import { sandboxMockItems } from "./harden-dashboard-sandbox-items";

/**
 * The mock client's dashboard (`VITE_CODEDEN_MOCK=1`): made-up projects with every kind of item,
 * high and low scores, and a trend with gaps. `?dashboard=empty|clear|one|large` in the page's
 * address picks another scenario when the app loads.
 */
export interface DashboardScenario {
  rollup: DashboardRollup;
  history(days: DashboardHistoryDays): DashboardHistory;
}

/** `fresh`: the rich items with a trend that knows today only (a new install). */
export type DashboardVariant = "rich" | "empty" | "clear" | "one" | "large" | "fresh";

const PROJECTS = [
  { id: "p-storefront", name: "Storefront" },
  { id: "p-billing", name: "Billing API" },
  { id: "p-notes", name: "notes-cli" },
  { id: "p-mobile", name: "Mobile app" },
  { id: "p-docs", name: "Docs site" },
];

import { otherItem, prItem } from "./harden-dashboard-builders";

function lines(projects: typeof PROJECTS, items: DashboardItem[]): DashboardRollup["projects"] {
  const running: Record<string, number> = { "p-storefront": 2, "p-billing": 1, "p-mobile": 3 };
  const owners = items.some((i) => i.projectId === DASHBOARD_NO_PROJECT)
    ? [...projects, { id: DASHBOARD_NO_PROJECT, name: DASHBOARD_NO_PROJECT_NAME }]
    : projects;
  return owners.map((p) => {
    const issues = ISSUES[p.id] ?? [];
    const stats = {
      running: running[p.id] ?? 0,
      openPrs: 0,
      ready: 0,
      failing: 0,
      blockers: 0,
      questions: 0,
      approvals: 0,
      failures: 0,
      needsYou: 0,
      held: 0,
      issues: issues.length,
    };
    for (const item of items)
      if (item.projectId === p.id) for (const k of dashboardStatsOf(item)) stats[k]++;
    const list = issues.map(([number, title, ageH]) => ({
      number,
      title,
      url: `https://github.com/example/${p.id.slice(2)}/issues/${number}`,
      updatedAt: new Date(Date.now() - ageH * 3_600_000).toISOString(),
    }));
    return { projectId: p.id, name: p.name, stats, issues: list };
  });
}

/** Each made-up project's open issues: number, title, hours since its last update. */
const ISSUES: Record<string, Array<[number, string, number]>> = {
  "p-storefront": [
    [88, "Checkout button jumps on slow networks", 3],
    [91, "Add Apple Pay to the express checkout", 30],
    [95, "Cart badge doesn't update after a merge", 52],
  ],
  "p-billing": [
    [64, "Round tax per line, not per invoice", 240],
    [70, "Webhook retries flood the log", 20],
  ],
  "p-notes": [[12, "Export to Markdown keeps empty headings", 70]],
};

const MEASURES: DashboardMeasure[] = ["openPrs", "issues", "blockers", "questions", "approvals"];
const SCALE: Record<DashboardMeasure, number> = {
  openPrs: 4,
  issues: 3,
  blockers: 2,
  questions: 1.5,
  approvals: 1,
};

function history(
  projects: typeof PROJECTS,
  days: DashboardHistoryDays,
  fresh = false,
): DashboardHistory {
  const today = new Date();
  const dayList = Array.from({ length: days }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1 - i), 12);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const series: DashboardSeries[] = projects.map((p, pi) => {
    const values = Object.fromEntries(
      MEASURES.map((m) => [m, [] as Array<number | null>]),
    ) as DashboardSeries["values"];
    const sources: DashboardSeries["sources"] = [];
    dayList.forEach((_, i) => {
      const fromEnd = days - 1 - i;
      // The log starts 45 days back for most projects; one project had no data for three days.
      // A fresh install knows today only.
      const known = fresh
        ? fromEnd === 0
        : fromEnd < 45 - pi * 6 && !(pi === 1 && fromEnd >= 8 && fromEnd <= 10);
      for (const m of MEASURES) {
        // A slow wave per project, offset so the lines stay apart, as real counts drift.
        const wave = Math.sin((i + pi * 7) / (m === "openPrs" || m === "issues" ? 9 : 6)) + 1;
        values[m].push(known ? Math.round(wave * SCALE[m] + (pi % 3)) : null);
      }
      sources.push(!known ? "none" : fromEnd < 10 ? "snapshot" : "derived");
    });
    return { projectId: p.id, values, sources };
  });
  return {
    days: dayList,
    series,
    firstSnapshotDay: dayList[Math.max(0, days - 10)] ?? null,
    generatedAt: new Date().toISOString(),
  };
}

/** Many projects and items, for the large-set check. */
function largeItems(projects: typeof PROJECTS): DashboardItem[] {
  return projects.flatMap((p, pi) =>
    Array.from({ length: 40 }, (_, n) =>
      prItem({
        project: p.id,
        number: 1000 + pi * 100 + n,
        title: `Generated change ${n + 1} in ${p.name}`,
        state: n % 3 === 0 ? "failing" : "ready",
        checks: n % 3 === 0 ? [4, 1, 0] : [5, 0, 0],
        failing: n % 3 === 0 ? ["test"] : [],
        lines: [40 + n * 7, 5, 2 + (n % 5)],
        confidence: [
          [["checks", "Checks", n % 3 === 0 ? -30 : 25]],
          0,
          n % 3 === 0 ? [{ id: "failing", label: "A check failed", limit: 20 }] : [],
        ],
        risk: [[["size", "Size", (n % 4) * 10]], 0, []],
        summary: [
          "Generated for the large-set check.",
          "Exercise the list.",
          "None.",
          "Low.",
          "Varies.",
          "None.",
        ],
        source: "facts",
        actions: n % 3 === 0 ? ["open"] : ["merge", "open"],
        ...(n % 3 === 0 ? { rowNote: "Merge isn't offered here: a check failed." } : {}),
        ageH: 2 + n,
      }),
    ),
  );
}

export function dashboardScenario(variant: DashboardVariant = "rich"): DashboardScenario {
  const projects =
    variant === "empty"
      ? []
      : variant === "one"
        ? PROJECTS.slice(0, 1)
        : variant === "large"
          ? Array.from({ length: 10 }, (_, i) => ({ id: `p-gen-${i}`, name: `project-${i + 1}` }))
          : PROJECTS;
  const items =
    variant === "rich" || variant === "fresh"
      ? [...richItems({ prItem, otherItem }), ...sandboxMockItems({ otherItem })]
      : variant === "one"
        ? [...richItems({ prItem, otherItem }), ...sandboxMockItems({ otherItem })].filter(
            (i) => i.projectId === "p-storefront",
          )
        : variant === "large"
          ? largeItems(projects)
          : [];
  return {
    rollup: {
      generatedAt: new Date().toISOString(),
      projects: lines(projects, items),
      items,
      summaries: { enabled: true, usedToday: 12, dailyCap: 40, model: "available" },
      storage: { ok: true, message: null },
    },
    history: (days) => history(projects, days, variant === "fresh"),
  };
}

export type { OtherSpec, PrSpec } from "./harden-dashboard-builders";

/** The scenario the page's address asks for (`?dashboard=…`), the rich one by default. */
export function dashboardVariantFromUrl(): DashboardVariant {
  if (typeof window === "undefined") return "rich";
  const asked = new URLSearchParams(window.location.search).get("dashboard");
  return asked === "empty" ||
    asked === "clear" ||
    asked === "one" ||
    asked === "large" ||
    asked === "fresh"
    ? asked
    : "rich";
}
