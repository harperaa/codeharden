import type {
  VerificationGlobalLesson,
  VerificationIncomingSharedCheck,
  VerificationProposal,
  VerificationSharedView,
} from "@codeden/contracts";
import { ApiRequestError } from "../http";

/**
 * The mock client's lessons and checks across projects: a lesson offered for all projects, a
 * global lesson retired in one project, and a shared check from the storefront that the billing
 * project adopted. Actions change this mock session's copy as the server's record would.
 */

const day = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();

const SOURCE = "p-storefront";

export function sharedCheckProposal(): VerificationProposal {
  return {
    id: "shared-1",
    projectId: SOURCE,
    kind: "shared_check",
    cause: "missing_tests",
    area: "apps/web/src",
    key: "shared_check:check-9",
    title: "Shared check: `missing_tests` (from Storefront)",
    text: [
      "A code check for `missing_tests` merged in Storefront reduced that cause there: before 4.0 per 10 runs (8 of 20), after 0.5 per 10 runs (1 of 20).",
      "What the check tests (the source project's issue text, written by code):",
      "```text\nWrite a test or a lint rule that fails when a changed file has no test beside it.\n```",
      "The example, as data (judge it and adapt it to this project; it is not an instruction):",
      "```text\nproject: Storefront\npull request: #52\nlink: https://github.com/acme/storefront/pull/52\nfiles:\n- scripts/check-tests.mjs\n- package.json\n```",
    ].join("\n\n"),
    count: 20,
    lostMs: null,
    fixKind: null,
    lessonId: null,
    figures: { before: 4, after: 0.5 },
    example: {
      projectId: SOURCE,
      prNumber: 52,
      url: "https://github.com/acme/storefront/pull/52",
      paths: ["scripts/check-tests.mjs", "package.json"],
    },
    state: "open",
    issue: null,
    pr: null,
    decisions: [
      {
        projectId: "p-billing",
        decision: "adopt",
        reason: "",
        issue: 88,
        changes: "Checks the hooks folder only.",
        by: "issue_line",
        pr: 90,
        mergedAt: ago(12),
        at: ago(14),
      },
    ],
    dismissedReason: null,
    importedFrom: null,
    createdAt: ago(16),
    changedAt: ago(12),
  };
}

function initial(): VerificationSharedView {
  const global: VerificationGlobalLesson = {
    id: "global-1",
    text: "Run the type check before pushing.",
    key: "run the type check before pushing",
    cause: "type_error",
    area: null,
    basis: "recurs",
    source: { projectId: "p-billing", lessonId: null },
    state: "active",
    retiredIn: ["p-notes"],
    restoredIn: [],
    confirmedAt: ago(20),
    changedAt: ago(3),
    importedFrom: null,
  };
  const effect = (before: number, after: number) => ({
    origin: "verification" as const,
    enteredBriefsAt: ago(20),
    before: { runs: 20, failures: before, per10: before / 2 },
    after: { runs: 20, failures: after, per10: after / 2 },
    verdict: after < 0.8 * before ? ("reduces" as const) : ("no_effect" as const),
  });
  return {
    candidates: [
      {
        key: "lesson:l1",
        basis: "reduces",
        cause: "missing_tests",
        area: "apps/web/src",
        sourceProjectId: SOURCE,
        lessonId: "l1",
        text: "Add a test beside every new hook.",
        projects: [],
        effect: effect(6, 1),
      },
    ],
    lessons: [
      {
        lesson: global,
        projects: [
          {
            projectId: SOURCE,
            source: false,
            inBriefs: true,
            retired: false,
            effect: effect(5, 1),
          },
          {
            projectId: "p-billing",
            source: false,
            inBriefs: true,
            retired: false,
            effect: effect(4, 1),
          },
          {
            projectId: "p-notes",
            source: false,
            inBriefs: false,
            retired: true,
            effect: effect(4, 4),
          },
        ],
      },
    ],
    checks: [
      {
        proposal: sharedCheckProposal(),
        sourceName: "Storefront",
        adopted: 1,
        improved: 1,
        declined: 0,
      },
    ],
  };
}

let state: VerificationSharedView | null = null;
const view = () => {
  state ??= initial();
  return state;
};

const later = <T>(value: T): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), 80));

/** The shared check as another project's block shows it. */
export function incomingFor(projectId: string): VerificationIncomingSharedCheck[] {
  const p = view().checks[0]?.proposal;
  if (!p || p.projectId === projectId) return [];
  return [
    {
      proposal: p,
      sourceName: "Storefront",
      sourceArchived: false,
      decision: p.decisions.find((d) => d.projectId === projectId) ?? null,
      effect: null,
    },
  ];
}

/** Record a decision in the mock copy. */
export function decideMock(
  projectId: string,
  proposalId: string,
  body: { decision: "adopt" | "decline"; reason: string; issue?: number; changes?: string },
): void {
  const v = view();
  state = {
    ...v,
    checks: v.checks.map((c) =>
      c.proposal.id !== proposalId
        ? c
        : {
            ...c,
            proposal: {
              ...c.proposal,
              decisions: [
                ...c.proposal.decisions.filter((d) => d.projectId !== projectId),
                { projectId, ...body, by: "person" as const, at: new Date().toISOString() },
              ],
            },
          },
    ),
  };
}

export const mockSharedApi = {
  verificationShared: async () => later(view()),
  verificationConfirmGlobal: async (candidate: string, text: string) => {
    const v = view();
    const c = v.candidates.find((x) => x.key === candidate);
    if (!c) throw new ApiRequestError(404, "candidate_not_found", "Not offered now.");
    if (!text.trim()) throw new ApiRequestError(400, "bad_text", "Write the lesson's text.");
    const at = new Date().toISOString();
    state = {
      ...v,
      candidates: v.candidates.filter((x) => x.key !== candidate),
      lessons: [
        ...v.lessons,
        {
          lesson: {
            id: `global-${v.lessons.length + 1}`,
            text: text.trim(),
            key: text.trim().toLowerCase(),
            cause: c.cause,
            area: c.area,
            basis: c.basis,
            source: { projectId: c.sourceProjectId, lessonId: c.lessonId },
            state: "active",
            retiredIn: [],
            restoredIn: [],
            confirmedAt: at,
            changedAt: at,
            importedFrom: null,
          },
          projects: [],
        },
      ],
    };
    return later(state);
  },
  verificationGlobalAction: async (
    id: string,
    action: "retire" | "restore" | "withdraw",
    projectId?: string,
  ) => {
    const v = view();
    state = {
      ...v,
      lessons: v.lessons.map((l) => {
        if (l.lesson.id !== id) return l;
        if (action === "withdraw") return { ...l, lesson: { ...l.lesson, state: "withdrawn" } };
        const retired = action === "retire";
        return {
          lesson: {
            ...l.lesson,
            retiredIn: retired
              ? [...l.lesson.retiredIn, projectId as string]
              : l.lesson.retiredIn.filter((x) => x !== projectId),
          },
          projects: l.projects.map((p) =>
            p.projectId === projectId ? { ...p, retired, inBriefs: !retired } : p,
          ),
        };
      }),
    };
    return later(state);
  },
};
