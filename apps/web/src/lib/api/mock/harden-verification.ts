import type { VerificationEscape, VerificationOverride } from "@codeden/contracts";
import type { DashboardApi } from "../harden-dashboard-api";
import { ApiRequestError } from "../http";
import {
  type VerificationVariant,
  verificationScenario,
  verificationVariantFromUrl,
} from "./harden-verification-scenario";

const later = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

type VerificationCalls = Pick<
  DashboardApi,
  | "verificationPage"
  | "verificationPrRuns"
  | "verificationAccept"
  | "verificationEscape"
  | "verificationVerify"
>;

/**
 * The mock client's Verification page calls. An accept marks the open item accepted, as the
 * server's record does; a head that isn't the open item's is refused like the server refuses it.
 */
export function mockVerificationApi(
  variant: VerificationVariant = verificationVariantFromUrl(),
): VerificationCalls {
  const scenario = verificationScenario(variant);
  const accepted = new Set<string>();
  const escapes: VerificationEscape[] = [];
  return {
    verificationPage: async (days) => {
      const page = scenario.page(days);
      return later({
        ...page,
        projects: page.projects.map((p) => ({
          ...p,
          open: p.open.map((o) => ({
            ...o,
            accepted: o.accepted || accepted.has(`${p.projectId}#${o.prNumber}#${o.headSha}`),
          })),
          escapes: [...escapes.filter((e) => e.projectId === p.projectId), ...p.escapes],
        })),
      });
    },
    verificationPrRuns: async (projectId, prNumber) => later(scenario.prRuns(projectId, prNumber)),
    verificationAccept: async (req) => {
      const item = scenario
        .page(30)
        .projects.find((p) => p.projectId === req.projectId)
        ?.open.find((o) => o.prNumber === req.prNumber);
      if (!item || item.headSha !== req.headSha) {
        throw new ApiRequestError(
          409,
          "head_changed",
          `#${req.prNumber} has a newer verified head since you looked. Nothing was accepted; look again.`,
        );
      }
      accepted.add(`${req.projectId}#${req.prNumber}#${req.headSha}`);
      const override: VerificationOverride = {
        id: `ov-${req.prNumber}`,
        projectId: req.projectId,
        origin: "verification",
        prNumber: req.prNumber,
        headSha: req.headSha,
        kind: "accept",
        checks: item.failures.map((f) => f.check),
        reason: req.reason,
        at: new Date().toISOString(),
      };
      return later(override);
    },
    verificationEscape: async (req) => {
      const recorded: VerificationEscape = {
        id: `esc-mock-${escapes.length + 1}`,
        projectId: req.projectId,
        origin: "verification",
        prNumber: req.prNumber,
        mergeSha: "c".repeat(40),
        source: "person",
        ref: null,
        shouldHaveCaught: req.shouldHaveCaught ?? "unknown",
        cause: req.cause ?? "other",
        note: req.note,
        at: new Date().toISOString(),
      };
      escapes.unshift(recorded);
      return later(recorded);
    },
    verificationVerify: async (_projectId, prNumber) =>
      later({
        kind: "started" as const,
        text: `Verifying #${prNumber}: one full run on its head.`,
      }),
  };
}
