import {
  type DashboardActionRequest,
  DashboardActionResult,
  DashboardCount,
  DashboardHistory,
  type DashboardHistoryDays,
  DashboardRefreshResult,
  DashboardRollup,
  DashboardSettings,
  type VerificationAcceptRequest,
  VerificationActiveCount,
  VerificationAllowSizeResult,
  VerificationEscape,
  type VerificationEscapeDecision,
  type VerificationEscapeRequest,
  VerificationFinding,
  type VerificationLocalTestsInput,
  VerificationModeView,
  VerificationOutsideTools,
  VerificationOverride,
  VerificationPage,
  type VerificationPageDays,
  VerificationPrChecks,
  VerificationPrRuns,
  type VerificationReviewByClass,
  VerificationVerifyResult,
} from "@codeden/contracts";
import { httpLearningApi, type LearningApi } from "./harden-learning-api";
import type { Fetcher } from "./http";

/** The Dashboard (`/api/harden/dashboard`, `docs/codeharden-dashboard.md`). */
export interface DashboardApi extends LearningApi {
  rollup(): Promise<DashboardRollup>;
  count(): Promise<DashboardCount>;
  history(days: DashboardHistoryDays): Promise<DashboardHistory>;
  /** One action on one item; refusals come back as `ApiRequestError` with the server's code. */
  act(req: DashboardActionRequest): Promise<DashboardActionResult>;
  /** Write a brief again: one item's, or every item's. */
  refresh(itemId?: string): Promise<DashboardRefreshResult>;
  settings(): Promise<DashboardSettings>;
  setSettings(settings: DashboardSettings): Promise<DashboardSettings>;
  /** The project's Verification mode, for the PM strip's switch. */
  verificationMode(projectId: string): Promise<VerificationModeView>;
  /** Switch it (this computer only). */
  setVerificationMode(projectId: string, mode: boolean): Promise<VerificationModeView>;
  /** Set the reviewer's model and effort per change class, replaced whole (this computer only). */
  setVerificationReviewByClass(
    projectId: string,
    byClass: VerificationReviewByClass,
  ): Promise<VerificationModeView>;
  /**
   * Confirm the local test commands (this computer only; sent with `confirm: true`, which only
   * the page's confirmation dialog calls). Both null switches local tests off.
   */
  setVerificationLocalTests(
    projectId: string,
    localTests: VerificationLocalTestsInput,
  ): Promise<VerificationModeView>;
  /** The Verification page over 7, 30 or 90 days. */
  verificationPage(days: VerificationPageDays): Promise<VerificationPage>;
  /** The sidebar's Verification badge: pull requests, releases and syncs under way right now. */
  verificationActiveCount(): Promise<VerificationActiveCount>;
  /** One pull request's runs, each with its checks and fix rounds. */
  verificationPrRuns(projectId: string, prNumber: number): Promise<VerificationPrRuns>;
  /** Every check GitHub reports on the pull request's head. */
  verificationPrChecks(projectId: string, prNumber: number): Promise<VerificationPrChecks>;
  /** Accept a head that didn't pass (this computer only). */
  verificationAccept(req: VerificationAcceptRequest): Promise<VerificationOverride>;
  /** Allow one pull request over the size limit, with why (this computer only). */
  verificationAllowSize(
    projectId: string,
    prNumber: number,
    reason: string,
  ): Promise<VerificationAllowSizeResult>;
  /** Record a problem found after a verified pull request merged. */
  verificationEscape(req: VerificationEscapeRequest): Promise<VerificationEscape>;
  /** Verify one pull request now: the run a PM's `verify_pull_request` starts. */
  verificationVerify(projectId: string, prNumber: number): Promise<VerificationVerifyResult>;
  /** Confirm or dismiss a fix-forward candidate (this computer only). */
  verificationDecideEscape(id: string, d: VerificationEscapeDecision): Promise<VerificationEscape>;
  /** The outside review tools confirmed, and the ones seen on recent pull requests. */
  verificationOutsideTools(projectId: string): Promise<VerificationOutsideTools>;
  /** Confirm the outside review tools that count (this computer only). */
  verificationConfirmTools(projectId: string, names: string[]): Promise<VerificationModeView>;
  /** Confirm an outside finding was addressed (this computer only). */
  verificationConfirmFinding(id: string): Promise<VerificationFinding>;
}

export function httpDashboardApi(http: Fetcher): DashboardApi {
  const base = "/harden/dashboard";
  return {
    ...httpLearningApi(http, `${base}/verification`),
    rollup: () => http.get(base, (v) => DashboardRollup.parse(v)),
    count: () => http.get(`${base}/count`, (v) => DashboardCount.parse(v)),
    history: (days) => http.get(`${base}/history?days=${days}`, (v) => DashboardHistory.parse(v)),
    act: (req) => http.post(`${base}/actions`, req, (v) => DashboardActionResult.parse(v)),
    refresh: (itemId) =>
      http.post(`${base}/refresh`, itemId ? { itemId } : {}, (v) =>
        DashboardRefreshResult.parse(v),
      ),
    settings: () => http.get(`${base}/settings`, (v) => DashboardSettings.parse(v)),
    setSettings: (settings) =>
      http.call("PUT", `${base}/settings`, settings, (v) => DashboardSettings.parse(v)),
    verificationMode: (projectId) =>
      http.get(`${base}/verification/projects/${encodeURIComponent(projectId)}/settings`, (v) =>
        VerificationModeView.parse(v),
      ),
    setVerificationMode: (projectId, mode) =>
      http.call(
        "PATCH",
        `${base}/verification/projects/${encodeURIComponent(projectId)}/settings`,
        { mode },
        (v) => VerificationModeView.parse(v),
      ),
    setVerificationReviewByClass: (projectId, reviewByClass) =>
      http.call(
        "PATCH",
        `${base}/verification/projects/${encodeURIComponent(projectId)}/settings`,
        { reviewByClass },
        (v) => VerificationModeView.parse(v),
      ),
    setVerificationLocalTests: (projectId, localTests) =>
      http.call(
        "PATCH",
        `${base}/verification/projects/${encodeURIComponent(projectId)}/settings`,
        { localTests, confirm: true },
        (v) => VerificationModeView.parse(v),
      ),
    verificationPage: (days) =>
      http.get(`${base}/verification?days=${days}`, (v) => VerificationPage.parse(v)),
    verificationActiveCount: () =>
      http.get(`${base}/verification/active-count`, (v) => VerificationActiveCount.parse(v)),
    verificationPrRuns: (projectId, prNumber) =>
      http.get(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/prs/${prNumber}`,
        (v) => VerificationPrRuns.parse(v),
      ),
    verificationPrChecks: (projectId, prNumber) =>
      http.get(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/prs/${prNumber}/checks`,
        (v) => VerificationPrChecks.parse(v),
      ),
    verificationAccept: (req) =>
      http.post(`${base}/verification/accept`, req, (v) => VerificationOverride.parse(v)),
    verificationAllowSize: (projectId, prNumber, reason) =>
      http.post(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/prs/${prNumber}/allow-size`,
        { reason },
        (v) => VerificationAllowSizeResult.parse(v),
      ),
    verificationEscape: (req) =>
      http.post(`${base}/verification/escapes`, req, (v) => VerificationEscape.parse(v)),
    verificationVerify: (projectId, prNumber) =>
      http.post(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/prs/${prNumber}/verify`,
        {},
        (v) => VerificationVerifyResult.parse(v),
      ),
    verificationDecideEscape: (id, d) =>
      http.post(`${base}/verification/escapes/${encodeURIComponent(id)}/decide`, d, (v) =>
        VerificationEscape.parse(v),
      ),
    verificationOutsideTools: (projectId) =>
      http.get(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/outside-tools`,
        (v) => VerificationOutsideTools.parse(v),
      ),
    verificationConfirmTools: (projectId, names) =>
      http.call(
        "PATCH",
        `${base}/verification/projects/${encodeURIComponent(projectId)}/settings`,
        { outsideReviewers: names, confirm: true },
        (v) => VerificationModeView.parse(v),
      ),
    verificationConfirmFinding: (id) =>
      http.post(`${base}/verification/findings/${encodeURIComponent(id)}/confirm`, {}, (v) =>
        VerificationFinding.parse(v),
      ),
  };
}
