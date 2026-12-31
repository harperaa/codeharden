import {
  DashboardSettings,
  dashboardStatsOf,
  type VerificationLocalTests,
  type VerificationModeView,
  type VerificationReviewByClass,
} from "@codeden/contracts";
import type { DashboardApi } from "../harden-dashboard-api";
import { ApiRequestError } from "../http";
import { type DashboardScenario, dashboardScenario } from "./harden-dashboard-scenario";
import { mockVerificationApi } from "./harden-verification";
import { mockLearningApi } from "./harden-verification-learning";

const later = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

/**
 * The mock client's dashboard: a seeded scenario across several made-up projects. Actions take
 * the item off the list, as the real ones do once the server settles them; a merge with a head
 * that isn't the item's is refused like the server refuses it, and a sync is never merged.
 */
export function mockDashboardApi(scenario: DashboardScenario = dashboardScenario()): DashboardApi {
  let { rollup } = scenario;
  let settings = DashboardSettings.parse({});
  // Verification mode per project: every mock project counts as a factory.
  const verificationModes = new Map<string, boolean>();
  const reviewers = new Map<string, VerificationReviewByClass>();
  const localTests = new Map<string, VerificationLocalTests>();
  const modeView = (projectId: string): VerificationModeView => {
    // On where nobody chose, as the server answers.
    const mode = verificationModes.get(projectId) ?? true;
    const reviewByClass = reviewers.get(projectId) ?? {};
    const local = localTests.get(projectId) ?? { test: null, testRelated: null, confirmedAt: null };
    return {
      projectId,
      mode,
      chosen: verificationModes.has(projectId),
      active: mode,
      blocked: null,
      record: null,
      reviewByClass,
      localTests: local,
    };
  };
  const recount = () => {
    rollup = {
      ...rollup,
      generatedAt: new Date().toISOString(),
      projects: rollup.projects.map((p) => {
        const stats = {
          ...p.stats,
          openPrs: 0,
          ready: 0,
          failing: 0,
          blockers: 0,
          questions: 0,
          approvals: 0,
          failures: 0,
          needsYou: 0,
          // Counted again like the rest: kept, it doubled after any action.
          held: 0,
        };
        for (const item of rollup.items) {
          if (item.projectId !== p.projectId) continue;
          for (const key of dashboardStatsOf(item)) stats[key]++;
        }
        return { ...p, stats };
      }),
    };
  };
  return {
    rollup: () => later(rollup),
    count: () =>
      later({
        needsYou: rollup.items.filter((i) => i.needsYou).length,
        total: rollup.items.length,
      }),
    history: (days) => later(scenario.history(days)),
    act: async (req) => {
      const item = rollup.items.find((i) => i.id === req.itemId);
      if (!item) {
        throw new ApiRequestError(404, "not_found", "That item isn't on the dashboard any more.");
      }
      if (req.action === "merge" && item.kind === "sync_pull_request") {
        throw new ApiRequestError(
          409,
          "sync_no_merge",
          "An upstream-sync pull request is merged only on the owner's decision.",
        );
      }
      if (req.action === "merge" && item.pr?.headSha !== req.head) {
        throw new ApiRequestError(
          409,
          "head_changed",
          `PR #${item.pr?.number} has a new head since you looked.`,
        );
      }
      const needed = (item.mergeAcknowledgements ?? []).map((a) => a.id).sort();
      if (
        req.action === "merge" &&
        needed.join(",") !== [...(req.acknowledged ?? [])].sort().join(",")
      ) {
        throw new ApiRequestError(
          409,
          "acknowledge_required",
          `PR #${item.pr?.number} needs you to acknowledge exactly: ${needed.join(", ")}.`,
        );
      }
      rollup = { ...rollup, items: rollup.items.filter((i) => i.id !== req.itemId) };
      recount();
      return later(
        { ok: true as const, message: `Done: ${req.action.replaceAll("_", " ")}.` },
        300,
      );
    },
    refresh: async () => later({ forgotten: 0 }),
    settings: async () => later(settings),
    setSettings: async (next) => {
      settings = next;
      rollup = {
        ...rollup,
        summaries: {
          ...rollup.summaries,
          enabled: next.summaries.enabled,
          dailyCap: next.summaries.dailyCap,
          model: next.summaries.enabled ? "available" : "off",
        },
      };
      return later(settings);
    },
    verificationMode: async (projectId) => later(modeView(projectId)),
    setVerificationMode: async (projectId, mode) => {
      verificationModes.set(projectId, mode);
      return later(modeView(projectId));
    },
    setVerificationReviewByClass: async (projectId, byClass) => {
      reviewers.set(projectId, byClass);
      return later(modeView(projectId));
    },
    setVerificationLocalTests: async (projectId, tests) => {
      const off = tests.test === null && tests.testRelated === null;
      localTests.set(projectId, {
        ...tests,
        confirmedAt: off ? null : new Date().toISOString(),
      });
      return later(modeView(projectId));
    },
    ...mockVerificationApi(),
    ...mockLearningApi(),
  };
}
