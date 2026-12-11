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
  VerificationEscape,
  type VerificationEscapeRequest,
  VerificationModeView,
  VerificationOverride,
  VerificationPage,
  type VerificationPageDays,
  VerificationPrRuns,
  VerificationVerifyResult,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/** The Dashboard (`/api/harden/dashboard`, `docs/codeharden-dashboard.md`). */
export interface DashboardApi {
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
  /** The Verification page over 7, 30 or 90 days. */
  verificationPage(days: VerificationPageDays): Promise<VerificationPage>;
  /** The sidebar's Verification badge: pull requests in verification right now. */
  verificationActiveCount(): Promise<VerificationActiveCount>;
  /** One pull request's runs, each with its checks and fix rounds. */
  verificationPrRuns(projectId: string, prNumber: number): Promise<VerificationPrRuns>;
  /** Accept a head that didn't pass (this computer only). */
  verificationAccept(req: VerificationAcceptRequest): Promise<VerificationOverride>;
  /** Record a problem found after a verified pull request merged. */
  verificationEscape(req: VerificationEscapeRequest): Promise<VerificationEscape>;
  /** Verify one pull request now: the run a PM's `verify_pull_request` starts. */
  verificationVerify(projectId: string, prNumber: number): Promise<VerificationVerifyResult>;
}

export function httpDashboardApi(http: Fetcher): DashboardApi {
  const base = "/harden/dashboard";
  return {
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
    verificationPage: (days) =>
      http.get(`${base}/verification?days=${days}`, (v) => VerificationPage.parse(v)),
    verificationActiveCount: () =>
      http.get(`${base}/verification/active-count`, (v) => VerificationActiveCount.parse(v)),
    verificationPrRuns: (projectId, prNumber) =>
      http.get(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/prs/${prNumber}`,
        (v) => VerificationPrRuns.parse(v),
      ),
    verificationAccept: (req) =>
      http.post(`${base}/verification/accept`, req, (v) => VerificationOverride.parse(v)),
    verificationEscape: (req) =>
      http.post(`${base}/verification/escapes`, req, (v) => VerificationEscape.parse(v)),
    verificationVerify: (projectId, prNumber) =>
      http.post(
        `${base}/verification/projects/${encodeURIComponent(projectId)}/prs/${prNumber}/verify`,
        {},
        (v) => VerificationVerifyResult.parse(v),
      ),
  };
}
