import type {
  VerificationLearningView,
  VerificationLessonView,
  VerificationProposal,
} from "@codeden/contracts";
import type { LearningApi } from "../harden-learning-api";
import { ApiRequestError } from "../http";
import { decideMock, incomingFor, mockSharedApi } from "./harden-verification-shared";

/**
 * The mock client's lessons and proposals for the Verification page: one lesson in briefs that
 * reduces its cause, one listed lesson waiting out its day, one carried over by Start a new
 * record, a factory lesson flagged "no effect" and an open code check. Actions change this mock session's copy as the server's record would.
 */

const day = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();

function learningFor(projectId: string): VerificationLearningView {
  const lesson = (
    id: string,
    text: string,
    state: VerificationLessonView["lesson"]["state"],
    createdDays: number,
  ): VerificationLessonView["lesson"] => ({
    id,
    projectId,
    origin: "verification",
    text,
    key: text.toLowerCase(),
    cause: "missing_tests",
    area: "apps/web/src",
    runId: `run-${id}`,
    prNumber: 40,
    reviewerProvider: "claude",
    times: 1,
    state,
    createdAt: ago(createdDays),
    lastSeenAt: ago(createdDays),
    changedAt: state === "listed" ? null : ago(createdDays - 1),
    replacedBy: null,
    importedFrom: null,
  });
  const proposal: VerificationProposal = {
    id: `${projectId}-prop-1`,
    projectId,
    kind: "code_check",
    cause: "missing_tests",
    area: "apps/web/src",
    key: "code_check:missing_tests:apps/web/src",
    title: "Add a check: missing tests in apps/web/src",
    text: [
      "Missing tests failed 3 runs in `apps/web/src` in the last 30 days.",
      "",
      "- #41 `apps/web/src/cart/total.ts`",
      "- #44 `apps/web/src/search/filters.ts`",
      "- #47 `apps/web/src/hooks/use-cart.ts`",
      "",
      "Add a check that fails when a changed file here has no test beside it.",
    ].join("\n"),
    count: 3,
    lostMs: null,
    fixKind: null,
    lessonId: null,
    figures: null,
    example: null,
    state: "open",
    issue: null,
    pr: null,
    decisions: [],
    dismissedReason: null,
    importedFrom: null,
    createdAt: ago(1),
    changedAt: ago(1),
  };
  return {
    projectId,
    learnFromReviews: true,
    mode: true,
    lessons: [
      {
        lesson: lesson("l1", "Add a test beside every new hook.", "in_briefs", 20),
        inBriefs: true,
        briefsFrom: null,
        effect: {
          origin: "verification",
          enteredBriefsAt: ago(19),
          before: { runs: 30, failures: 6, per10: 2 },
          after: { runs: 24, failures: 1, per10: 0.4 },
          verdict: "reduces",
        },
      },
      {
        lesson: lesson("l2", "Keep route handlers small.", "listed", 0),
        inBriefs: false,
        briefsFrom: new Date(Date.now() + day).toISOString(),
        effect: null,
      },
      {
        // Carried over by Start a new record: never promoted by code.
        lesson: {
          ...lesson("l3", "Name the migration after the table it changes.", "listed", 40),
          importedFrom: "harden-verification.set-aside-1.db",
        },
        inBriefs: false,
        briefsFrom: ago(39),
        effect: null,
      },
    ],
    factoryLessons: [
      {
        id: "f1",
        text: "Run the migration check after editing a table file.",
        times: 3,
        createdAt: ago(12),
        lastSeenAt: ago(2),
        inBriefsAt: ago(11),
        noEffect: true,
      },
    ],
    proposals: [proposal],
    corrections: [{ cause: "missing_tests", count: 4, by: { owning_session: 3, person: 1 } }],
    sharedChecks: incomingFor(projectId),
  };
}

export function mockLearningApi(): LearningApi {
  const views = new Map<string, VerificationLearningView>();
  const of = (projectId: string) => {
    let v = views.get(projectId);
    if (!v) {
      v = learningFor(projectId);
      views.set(projectId, v);
    }
    return v;
  };
  const later = <T>(value: T): Promise<T> =>
    new Promise((resolve) => setTimeout(() => resolve(value), 80));
  return {
    verificationLearning: async (projectId) => later(of(projectId)),
    verificationLessonAction: async (projectId, lessonId, action) => {
      const v = of(projectId);
      const state = action === "retire" ? "retired" : "restored";
      const next: VerificationLearningView =
        action === "forget"
          ? { ...v, factoryLessons: v.factoryLessons.filter((l) => l.id !== lessonId) }
          : {
              ...v,
              lessons: v.lessons.map((l) =>
                l.lesson.id === lessonId
                  ? { ...l, lesson: { ...l.lesson, state }, inBriefs: state === "restored" }
                  : l,
              ),
            };
      views.set(projectId, next);
      return later(next);
    },
    verificationProposalAction: async (projectId, proposalId, action, reason) => {
      const v = of(projectId);
      if (action === "dismiss" && !reason) {
        throw new ApiRequestError(400, "reason_required", "Say why it is dismissed.");
      }
      const next: VerificationLearningView = {
        ...v,
        proposals: v.proposals.map((p) =>
          p.id !== proposalId
            ? p
            : action === "file"
              ? { ...p, state: "filed", issue: 321 }
              : { ...p, state: "dismissed", dismissedReason: reason ?? null },
        ),
      };
      views.set(projectId, next);
      return later(next);
    },
    ...mockSharedApi,
    verificationSharedDecision: async (projectId, proposalId, body) => {
      if (body.decision === "decline" && !body.reason.trim()) {
        throw new ApiRequestError(400, "reason_required", "Say why it is declined.");
      }
      if (body.decision === "adopt" && body.issue === undefined) {
        throw new ApiRequestError(400, "issue_required", "Name this project's own issue.");
      }
      decideMock(projectId, proposalId, body);
      const next = { ...of(projectId), sharedChecks: incomingFor(projectId) };
      views.set(projectId, next);
      return later(next);
    },
  };
}
