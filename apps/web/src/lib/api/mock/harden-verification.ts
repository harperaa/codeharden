import type {
  VerificationEscape,
  VerificationFinding,
  VerificationMeasures,
  VerificationOverride,
  VerificationSizeAllowance,
} from "@codeden/contracts";
import type { DashboardApi } from "../harden-dashboard-api";
import { ApiRequestError } from "../http";
import {
  type VerificationVariant,
  verificationScenario,
  verificationVariantFromUrl,
} from "./harden-verification-scenario";
import { mockHeadChecks } from "./harden-verification-scenario-track";

const later = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

type VerificationCalls = Pick<
  DashboardApi,
  | "verificationPage"
  | "verificationActiveCount"
  | "verificationPrRuns"
  | "verificationPrChecks"
  | "verificationAccept"
  | "verificationAllowSize"
  | "verificationEscape"
  | "verificationVerify"
  | "verificationDecideEscape"
  | "verificationOutsideTools"
  | "verificationConfirmTools"
  | "verificationConfirmFinding"
>;

/**
 * Adds the accepts and escapes recorded in this mock session to a set of measures, as the
 * server's figures count them.
 */
function withActions(
  m: VerificationMeasures,
  accepts: number,
  recorded: VerificationEscape[],
): VerificationMeasures {
  if (accepts === 0 && recorded.length === 0) return m;
  const byCheck = { ...m.escapes.byCheck };
  for (const e of recorded) byCheck[e.shouldHaveCaught] = (byCheck[e.shouldHaveCaught] ?? 0) + 1;
  const count = m.escapes.count + recorded.length;
  const merges = m.escapes.verifiedMerges;
  return {
    ...m,
    overrides: { ...m.overrides, accept: m.overrides.accept + accepts },
    escapes: { ...m.escapes, count, rate: merges > 0 ? count / merges : null, byCheck },
  };
}

/**
 * The mock client's Verification page calls. An accept marks the open item accepted, as the
 * server's record does; a head that isn't the open item's is refused like the server refuses it,
 * and accepting the same head again answers the first accept. Accepts and escapes count in the
 * measures.
 */
export function mockVerificationApi(
  variant: VerificationVariant = verificationVariantFromUrl(),
): VerificationCalls {
  const scenario = verificationScenario(variant);
  const accepted = new Map<string, VerificationOverride>();
  const escapes: VerificationEscape[] = [];
  const decided = new Map<string, VerificationEscape>();
  const confirmedTools = new Map<string, string[]>();
  const confirmedFindings = new Set<string>();
  const allowedSizes = new Map<string, VerificationSizeAllowance>();
  const acceptsOf = (projectId?: string) =>
    [...accepted.values()].filter((o) => projectId === undefined || o.projectId === projectId)
      .length;
  return {
    verificationPage: async (days) => {
      const page = scenario.page(days);
      // A confirmed candidate counts as an escape everywhere; a dismissed one nowhere.
      const confirmedAll = [...decided.values()].filter((d) => d.state === "confirmed");
      return later({
        ...page,
        all: {
          ...page.all,
          measures: withActions(page.all.measures, acceptsOf(), [...escapes, ...confirmedAll]),
        },
        projects: page.projects.map((p) => {
          const mine = escapes.filter((e) => e.projectId === p.projectId);
          const confirmedHere = p.escapeCandidates.flatMap((e) => {
            const d = decided.get(e.id);
            return d?.state === "confirmed" ? [d] : [];
          });
          const tools = confirmedTools.get(p.projectId);
          return {
            ...p,
            measures: withActions(p.measures, acceptsOf(p.projectId), [...mine, ...confirmedHere]),
            open: p.open.map((o) => ({
              ...o,
              // Its size allowed: verification runs again.
              ...(allowedSizes.has(`${p.projectId}#${o.prNumber}`)
                ? { state: "running" as const, failures: [], finishedAt: null }
                : {}),
              accepted: o.accepted || accepted.has(`${p.projectId}#${o.prNumber}#${o.headSha}`),
            })),
            escapes: [...confirmedHere, ...mine, ...p.escapes],
            escapeCandidates: p.escapeCandidates.filter((e) => !decided.has(e.id)),
            outside: {
              ...p.outside,
              confirmed: tools ?? p.outside.confirmed,
              tools: p.outside.tools.map((t) => {
                // Each confirmed finding moves from possibly addressed to addressed, once.
                const moved = p.outside.possiblyAddressed.filter(
                  (f) => confirmedFindings.has(f.id) && (f.tool ?? "unknown") === t.tool,
                ).length;
                return moved === 0
                  ? t
                  : {
                      ...t,
                      possiblyAddressed: t.possiblyAddressed - moved,
                      addressed: t.addressed + moved,
                    };
              }),
              possiblyAddressed: p.outside.possiblyAddressed.filter(
                (f) => !confirmedFindings.has(f.id),
              ),
            },
          };
        }),
      });
    },
    // As the server counts: open items, releases and syncs that are still running.
    verificationActiveCount: async () => {
      const { projects } = scenario.page(30);
      const running = (key: "open" | "releases" | "syncs") =>
        projects.reduce((n, p) => n + p[key].filter((x) => x.state === "running").length, 0);
      const releases = running("releases");
      const syncs = running("syncs");
      return later({ active: running("open") + releases + syncs, releases, syncs });
    },
    verificationPrChecks: async (projectId, prNumber) =>
      later({ projectId, prNumber, checks: mockHeadChecks(projectId, prNumber), problem: null }),
    verificationPrRuns: async (projectId, prNumber) => {
      const runs = scenario.prRuns(projectId, prNumber);
      const mine = allowedSizes.get(`${projectId}#${prNumber}`);
      return later({ ...runs, sizeAllowances: [...runs.sizeAllowances, ...(mine ? [mine] : [])] });
    },
    verificationAllowSize: async (projectId, prNumber, reason) => {
      allowedSizes.set(`${projectId}#${prNumber}`, {
        id: `size-${prNumber}`,
        projectId,
        prNumber,
        sessionId: null,
        reason,
        allowedBy: { kind: "person", sessionId: null },
        measured: { lines: 5421, files: 48 },
        ceiling: { lines: 6506, files: 58 },
        carriedFrom: null,
        at: new Date().toISOString(),
      });
      return later({
        text: `Recorded: #${prNumber} may be over the size limit, and its verification starts again by itself.`,
      });
    },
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
      const key = `${req.projectId}#${req.prNumber}#${req.headSha}`;
      const first = accepted.get(key);
      if (first) return later(first);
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
      accepted.set(key, override);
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
        state: "confirmed",
        dismissedReason: null,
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
    verificationDecideEscape: async (id, d) => {
      const candidate = scenario
        .page(30)
        .projects.flatMap((p) => p.escapeCandidates)
        .find((e) => e.id === id);
      if (!candidate)
        throw new ApiRequestError(404, "verification_escape", "No escape with that id");
      if (decided.has(id)) {
        throw new ApiRequestError(409, "verification_escape_decided", "This escape is decided.");
      }
      const out: VerificationEscape =
        d.decision === "confirm"
          ? {
              ...candidate,
              state: "confirmed",
              shouldHaveCaught: d.shouldHaveCaught,
              note: `${candidate.note} — confirmed: ${d.reason}`,
            }
          : { ...candidate, state: "dismissed", dismissedReason: d.reason };
      decided.set(id, out);
      return later(out);
    },
    verificationOutsideTools: async (projectId) => {
      const view = scenario.page(30).projects.find((p) => p.projectId === projectId)?.outside;
      return later({
        confirmed: confirmedTools.get(projectId) ?? view?.confirmed ?? [],
        seen: view?.seen ?? [],
      });
    },
    verificationConfirmTools: async (projectId, names) => {
      confirmedTools.set(projectId, names);
      return later({
        projectId,
        mode: true,
        chosen: true,
        active: true,
        blocked: null,
        record: null,
        reviewByClass: {},
        localTests: { test: null, testRelated: null, confirmedAt: null },
      });
    },
    verificationConfirmFinding: async (id) => {
      const f = scenario
        .page(30)
        .projects.flatMap((p) => p.outside.possiblyAddressed.map((x) => ({ p, x })))
        .find((e) => e.x.id === id);
      if (!f) throw new ApiRequestError(404, "verification_finding", "No finding with that id");
      confirmedFindings.add(id);
      // The finding as the server answers it: addressed, confirmed by a person.
      const finding: VerificationFinding = {
        id,
        projectId: f.p.projectId,
        origin: "verification",
        prNumber: f.x.prNumber,
        runId: null,
        headSha: "d".repeat(40),
        source: "outside_review",
        tool: f.x.tool,
        ruleId: null,
        severity: null,
        cause: "other",
        path: f.x.path,
        lines: null,
        text: f.x.text,
        url: f.x.url,
        state: "addressed",
        touchedBy: null,
        confirmedBy: "person",
        dismissedReason: null,
        reportedAt: null,
        at: new Date().toISOString(),
      };
      return later(finding);
    },
  };
}
