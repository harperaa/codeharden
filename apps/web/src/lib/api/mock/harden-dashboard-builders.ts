import type {
  DashboardAction,
  DashboardActionKind,
  DashboardItem,
  DashboardMergeAck,
  DashboardScore,
  ReviewDecision,
} from "@codeden/contracts";

/** Builders of the mock scenario's items (`harden-dashboard-scenario.ts`). */
export const H = 3600_000;
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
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
const acts = (
  kinds: DashboardActionKind[],
  labels: Partial<Record<DashboardActionKind, string>> = {},
): DashboardAction[] =>
  kinds.map((kind, i) => ({
    kind,
    label: labels[kind] ?? ACTION_LABEL[kind],
    primary: i === 0,
    confirm: CONFIRM.has(kind),
  }));

export interface PrSpec {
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
  /** Why Merge isn't offered (the row's note). */
  rowNote?: string;
  skipped?: number;
  /** What Merge asks the person to acknowledge first, worded as the server words it. */
  acks?: DashboardMergeAck[];
  /** Its changed files are being read: seconds since the last read finished (null: none yet). */
  reading?: number | null;
}

export function prItem(s: PrSpec): DashboardItem {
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
      checks: {
        total: passed + failed + pending + (s.skipped ?? 0),
        passed,
        failed,
        pending,
        skipped: s.skipped ?? 0,
      },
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
      fingerprint: `mock-${s.number}-${passed}-${failed}-${pending}`,
    },
    links: [
      { kind: "pr", label: `PR #${s.number}`, url },
      { kind: "project", label: "Project", to: `/projects/${s.project}` },
    ],
    // As the server words it: a pull request without Merge leads to itself.
    // As the server words them: "Open pull request", and "Merge…" when Merge asks first.
    actions: acts(s.actions, {
      open: "Open pull request",
      ...(s.acks?.length ? { merge: "Merge…" } : {}),
    }),
    note: s.rowNote ?? null,
    ...(s.acks?.length ? { mergeAcknowledgements: s.acks } : {}),
    ...(s.reading !== undefined
      ? { filesReading: { lastReadAt: s.reading === null ? null : ago(s.reading * 1000) } }
      : {}),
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

export interface OtherSpec {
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
  /** Actions worded otherwise ("Open in Inbox"). */
  labels?: Partial<Record<DashboardActionKind, string>>;
  rowNote?: string;
}

export function otherItem(s: OtherSpec): DashboardItem {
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
    actions: acts(s.actions, s.labels),
    note: s.rowNote ?? null,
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
