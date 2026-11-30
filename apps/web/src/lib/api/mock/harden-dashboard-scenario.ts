import type {
  DashboardAction,
  DashboardActionKind,
  DashboardHistory,
  DashboardHistoryDays,
  DashboardItem,
  DashboardMeasure,
  DashboardRollup,
  DashboardScore,
  DashboardSeries,
  ReviewDecision,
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

export type DashboardVariant = "rich" | "empty" | "clear" | "one" | "large";

const PROJECTS = [
  { id: "p-storefront", name: "Storefront" },
  { id: "p-billing", name: "Billing API" },
  { id: "p-notes", name: "notes-cli" },
  { id: "p-mobile", name: "Mobile app" },
  { id: "p-docs", name: "Docs site" },
];

const H = 3600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

type F = [id: string, label: string, points: number];
interface Cap {
  id: string;
  label: string;
  limit: number;
}

function score(
  kind: "confidence" | "risk",
  factors: F[],
  delta: number,
  caps: Cap[],
  note: string | null,
): DashboardScore {
  const start = kind === "confidence" ? 30 : 20;
  const base = clamp(start + factors.reduce((s, f) => s + f[2], 0));
  let value = clamp(base + delta);
  const out = caps.map((c) => {
    const applied = kind === "confidence" ? value > c.limit : value < c.limit;
    if (applied) value = c.limit;
    return { ...c, applied };
  });
  return {
    value,
    base,
    modelDelta: delta,
    factors: [
      { id: "start", label: "Starting point", points: start },
      ...factors.map(([id, label, points]) => ({ id, label, points })),
    ],
    caps: out,
    modelNote: note,
  };
}

const ACTION_LABEL: Record<DashboardActionKind, string> = {
  merge: "Merge",
  sync_decision: "Decide",
  answer: "Answer",
  take_recommendation: "Take recommendation",
  approve: "Approve",
  deny: "Deny",
  retry: "Retry",
  dismiss: "Dismiss",
  approve_spec: "Approve spec",
  release_hold: "Release hold",
  run_setup: "Run them",
  open: "Open",
  delete_sandbox: "Delete",
  revoke_link: "Revoke link",
};
const CONFIRM = new Set<DashboardActionKind>([
  "delete_sandbox",
  "revoke_link",
  "merge",
  "take_recommendation",
  "approve",
  "deny",
  "dismiss",
  "approve_spec",
  "release_hold",
  "run_setup",
]);
const acts = (...kinds: DashboardActionKind[]): DashboardAction[] =>
  kinds.map((kind, i) => ({
    kind,
    label: ACTION_LABEL[kind],
    primary: i === 0,
    confirm: CONFIRM.has(kind),
  }));

interface PrSpec {
  project: string;
  number: number;
  title: string;
  state: DashboardItem["state"];
  needsYou?: boolean;
  priority?: DashboardItem["priority"];
  kind?: DashboardItem["kind"];
  author?: string;
  checks?: [passed: number, failed: number, pending: number];
  failing?: string[];
  review?: ReviewDecision;
  mergeable?: "mergeable" | "conflicting" | "unknown";
  lines?: [number, number, number] | null;
  sensitive?: string[];
  protectedPaths?: string[];
  confidence: [F[], number, Cap[]];
  risk: [F[], number, Cap[]];
  note?: string;
  summary: [
    text: string,
    objective: string,
    impact: string,
    risk: string,
    confidence: string,
    concerns: string,
  ];
  source?: "model" | "facts";
  actions: DashboardActionKind[];
  ageH: number;
  need?: string | null;
  branch?: string;
}

function prItem(s: PrSpec): DashboardItem {
  const [passed, failed, pending] = s.checks ?? [6, 0, 0];
  const head = `${s.number}`.padStart(4, "0").repeat(10);
  const url = `https://github.com/example/${s.project.slice(2)}/pull/${s.number}`;
  return {
    id: `pr:${s.project}:${s.number}`,
    kind: s.kind ?? "pull_request",
    projectId: s.project,
    title: s.title,
    priority: s.priority ?? "normal",
    needsYou: s.needsYou ?? true,
    state: s.state,
    need:
      s.need !== undefined
        ? s.need
        : s.state === "ready"
          ? `Review and merge PR #${s.number}`
          : null,
    createdAt: ago(s.ageH * H),
    updatedAt: ago((s.ageH / 3) * H),
    pr: {
      number: s.number,
      url,
      headSha: head,
      headBranch: s.branch ?? `feature/${s.number}`,
      baseBranch: "main",
      author: s.author ?? "maintainer",
      draft: false,
      checks: { total: passed + failed + pending, passed, failed, pending },
      failingChecks: s.failing ?? [],
      reviewDecision: s.review ?? "approved",
      approvals: s.review === "approved" || s.review === undefined ? 1 : 0,
      mergeable: s.mergeable ?? "mergeable",
      additions: s.lines ? s.lines[0] : null,
      deletions: s.lines ? s.lines[1] : null,
      changedFiles: s.lines ? s.lines[2] : null,
      sensitive: s.sensitive ?? [],
      protectedPaths: s.protectedPaths ?? [],
      openedAt: ago(s.ageH * H),
    },
    links: [
      { kind: "pr", label: `PR #${s.number}`, url },
      { kind: "project", label: "Project", to: `/projects/${s.project}` },
    ],
    actions: acts(...s.actions),
    question: null,
    recommendation: null,
    assessment: {
      confidence: score("confidence", ...s.confidence, s.note ?? null),
      risk: score("risk", ...s.risk, s.note ?? null),
      summary: {
        source: s.source ?? "model",
        text: s.summary[0],
        objective: s.summary[1],
        impact: s.summary[2],
        risk: s.summary[3],
        confidence: s.summary[4],
        concerns: s.summary[5],
      },
      head,
      computedAt: ago(4 * 60_000),
    },
    pending: false,
    refs: {
      inboxItemId: null,
      factoryItemId: null,
      sessionId: null,
      issueNumber: null,
      specVersion: null,
    },
  };
}

interface OtherSpec {
  id: string;
  project: string;
  kind: DashboardItem["kind"];
  title: string;
  state: DashboardItem["state"];
  priority?: DashboardItem["priority"];
  needsYou?: boolean;
  need: string;
  actions: DashboardActionKind[];
  ageH: number;
  /** Text, objective, impact, concerns. */
  summary: [string, string, string, string];
  question?: DashboardItem["question"];
  recommendation?: DashboardItem["recommendation"];
  specVersion?: string;
}

function otherItem(s: OtherSpec): DashboardItem {
  return {
    id: s.id,
    kind: s.kind,
    projectId: s.project,
    title: s.title,
    priority: s.priority ?? "normal",
    needsYou: s.needsYou ?? true,
    state: s.state,
    need: s.need,
    createdAt: ago(s.ageH * H),
    updatedAt: ago((s.ageH / 2) * H),
    pr: null,
    links: [
      { kind: "inbox", label: "In the inbox", to: "/inbox" },
      { kind: "project", label: "Project", to: `/projects/${s.project}` },
    ],
    actions: acts(...s.actions),
    question: s.question ?? null,
    recommendation: s.recommendation ?? null,
    assessment: {
      confidence: null,
      risk: null,
      summary: {
        source: "model",
        text: s.summary[0],
        objective: s.summary[1],
        impact: s.summary[2],
        risk: "Not scored: it is not a merge.",
        confidence: "Not scored: it is not a merge.",
        concerns: s.summary[3],
      },
      head: null,
      computedAt: ago(6 * 60_000),
    },
    pending: false,
    refs: {
      inboxItemId: s.id.startsWith("inbox:") ? s.id.slice(6) : null,
      factoryItemId: s.id.startsWith("factory:") ? (s.id.split(":")[2] ?? null) : null,
      sessionId: null,
      // A held issue's number is the last part of its id (`held:<project>:<n>`).
      issueNumber: s.id.startsWith("held:") ? Number(s.id.split(":")[2]) || null : null,
      specVersion: s.specVersion ?? null,
    },
  };
}

function lines(projects: typeof PROJECTS, items: DashboardItem[]): DashboardRollup["projects"] {
  const running: Record<string, number> = { "p-storefront": 2, "p-billing": 1, "p-mobile": 3 };
  const owners = items.some((i) => i.projectId === DASHBOARD_NO_PROJECT)
    ? [...projects, { id: DASHBOARD_NO_PROJECT, name: DASHBOARD_NO_PROJECT_NAME }]
    : projects;
  return owners.map((p) => {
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
    };
    for (const item of items)
      if (item.projectId === p.id) for (const k of dashboardStatsOf(item)) stats[k]++;
    return { projectId: p.id, name: p.name, stats };
  });
}

const MEASURES: DashboardMeasure[] = ["openPrs", "blockers", "questions", "approvals"];

function history(projects: typeof PROJECTS, days: DashboardHistoryDays): DashboardHistory {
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
      const known = fromEnd < 45 - pi * 6 && !(pi === 1 && fromEnd >= 8 && fromEnd <= 10);
      for (const m of MEASURES) {
        const wave = Math.sin((i + pi * 3) / (m === "openPrs" ? 5 : 3)) + 1;
        const scale = { openPrs: 4, blockers: 2, questions: 1.5, approvals: 1 }[m];
        values[m].push(known ? Math.round(wave * scale + (m === "openPrs" ? pi % 3 : 0)) : null);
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
    variant === "rich"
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
    history: (days) => history(projects, days),
  };
}

export type { OtherSpec, PrSpec };

/** The scenario the page's address asks for (`?dashboard=…`), the rich one by default. */
export function dashboardVariantFromUrl(): DashboardVariant {
  if (typeof window === "undefined") return "rich";
  const asked = new URLSearchParams(window.location.search).get("dashboard");
  return asked === "empty" || asked === "clear" || asked === "one" || asked === "large"
    ? asked
    : "rich";
}
