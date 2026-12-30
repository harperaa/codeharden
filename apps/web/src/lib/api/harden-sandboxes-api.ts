import {
  type CloudBackendId,
  DeleteHardenSandboxResult,
  HardenBackendSpend,
  type HardenComputeQuery,
  HardenComputeReport,
  HardenHandoffChanges,
  HardenHandoffOptions,
  HardenHandoffResult,
  type HardenHandoffTarget,
  type HardenKeyDelivery,
  HardenLedgerStartOver,
  type HardenLiveSandbox,
  HardenLiveSandboxes,
  HardenMustStopRepairResult,
  HardenPlacements,
  type HardenPlacementsQueryInit,
  HardenPrepareStatus,
  HardenPublicLinkMade,
  HardenPublicLinkState,
  HardenPublicLinks,
  HardenRepoProtection,
  HardenRunnerLog,
  HardenSandboxBackendStatus,
  HardenSandboxesSettingsView,
  HardenSandboxesStatus,
  type HardenSandboxSecretKey,
  HardenSandboxStats,
  HardenSecurityHolds,
  HardenSessionPlacement,
  type HardenSettleRun,
  HardenSignInStopped,
  HardenSignInTest,
  HardenSignInView,
  type SetHardenEndpoint,
  type SetHardenSandboxesSettings,
  type StartHardenHandoffInit,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/** Settings › Sandboxes (`/api/harden/sandboxes`, `docs/codeharden-cloud-sandboxes.md` §7). */
export interface HardenSandboxesApi {
  settings(): Promise<HardenSandboxesSettingsView>;
  /** From another device, only changes that make sandboxes stricter are taken. */
  saveSettings(settings: SetHardenSandboxesSettings): Promise<HardenSandboxesSettingsView>;
  /** Keep a credential in the keychain; its value is never shown back. This computer only. */
  setCredential(key: HardenSandboxSecretKey, value: string): Promise<HardenSandboxesSettingsView>;
  /** This computer only. */
  removeCredential(key: HardenSandboxSecretKey): Promise<HardenSandboxesSettingsView>;
  status(): Promise<HardenSandboxesStatus>;
  /** Check a backend now: no sandbox is made and nothing is billed. */
  test(backend: CloudBackendId): Promise<HardenSandboxBackendStatus>;
  sandboxes(): Promise<HardenLiveSandboxes>;
  /** Stop a sandbox, keeping its disk. */
  stop(backend: HardenLiveSandbox["backend"], name: string): Promise<HardenLiveSandboxes>;
  /** Set an unreadable must-stop record aside and start a new one. This computer only. */
  repairMustStop(): Promise<HardenMustStopRepairResult>;
  /** Sessions held by a security notice about their sandbox's push (F1). */
  securityHolds(): Promise<HardenSecurityHolds>;
  /** Lift a session's security hold. This computer only. */
  liftSecurityHold(sessionId: string): Promise<HardenSecurityHolds>;
  /** Set an unreadable holds file aside. This computer only. */
  repairSecurityHolds(): Promise<HardenSecurityHolds>;
  /** Delete a sandbox by the archive rule: one holding unpushed work is kept unless `force`. */
  remove(
    backend: HardenLiveSandbox["backend"],
    name: string,
    force: boolean,
  ): Promise<DeleteHardenSandboxResult>;
  /** The "Runs on" picker's places for a new session of a project (§8.1). */
  placements(query: HardenPlacementsQueryInit): Promise<HardenPlacements>;
  /** Where a session runs, and the places its project's next sessions can start (§8.2). */
  sessionPlacement(sessionId: string): Promise<HardenSessionPlacement>;
  /** What sandboxes cost in a range (the Usage page's compute section, §10.3); estimated. */
  compute(query: HardenComputeQuery): Promise<HardenComputeReport>;
  /** A session's sandbox's live CPU, memory and disk; never wakes a stopped one (§10.2). */
  stats(sessionId: string): Promise<HardenSandboxStats>;
  /**
   * Set an unreadable or missing compute ledger aside and start a new one, carrying this
   * month's spending over when the old file still opens. This computer only.
   */
  startNewLedger(): Promise<HardenLedgerStartOver>;
  /**
   * Book a finished run whose cost can't be bounded at what the provider billed for it, as the
   * person read it from their bill: the way out of a month that can't be counted. This
   * computer only.
   */
  settleRun(req: HardenSettleRun): Promise<HardenBackendSpend>;
  /** Provider sign-in for sandboxes (§9.2, C6): what is stored (never a value) and used. */
  signIn(): Promise<HardenSignInView>;
  /** Keep a provider's credential for sandboxes in the keychain. This computer only. */
  setSignIn(provider: string, option: string, value: string): Promise<HardenSignInView>;
  /** This computer only. Running sandboxes keep what they were sent until they stop. */
  removeSignIn(provider: string, option: string): Promise<HardenSignInView>;
  /** Which credential the provider's sandboxes use: `default` or one option. This computer only. */
  setSignInUse(provider: string, use: string): Promise<HardenSignInView>;
  /** Save OpenCode's OpenAI-compatible endpoint (base URL, provider id, models; no key). This computer only. */
  setSignInEndpoint(
    provider: string,
    settings: SetHardenEndpoint["settings"],
  ): Promise<HardenSignInView>;
  /** Run the provider's version and sign-in status in a throwaway sandbox (no model call). */
  testSignIn(provider: string, backend: string): Promise<HardenSignInTest>;
  /** Stop the sandboxes whose runners hold the provider's credential (their disks are kept). */
  stopSignInHolders(provider: string): Promise<HardenSignInStopped>;
  /** A GitHub project's default branch protection, read once (again with `refresh`). */
  protection(projectId: string, refresh?: boolean): Promise<HardenRepoProtection>;
  /** Where a backend's runner image preparation stands (§5.4, C7). */
  prepareStatus(backend: CloudBackendId): Promise<HardenPrepareStatus>;
  /** Prepare (or check) a backend's runner image now; poll `prepareStatus` for its progress. */
  prepare(backend: CloudBackendId): Promise<HardenPrepareStatus>;
  /**
   * Deliver a provider's key over the link or at the provider's proxy (C8); applied to its
   * sandboxes at once. This computer only.
   */
  setKeyDelivery(provider: string, mode: HardenKeyDelivery): Promise<HardenSignInView>;
  /** A running sandbox's runner output, redacted and bounded; never wakes a stopped one (C8). */
  runnerLog(backend: CloudBackendId, name: string): Promise<HardenRunnerLog>;
  /** Whether the session's preview may get a public link, and the one it has (C9). */
  publicLinkState(sessionId: string): Promise<HardenPublicLinkState>;
  /** Make the session's preview's public link; its URL is in this answer only. This computer only. */
  makePublicLink(sessionId: string): Promise<HardenPublicLinkMade>;
  /** Revoke the session's public link (any device). */
  revokePublicLink(sessionId: string): Promise<HardenPublicLinkState>;
  /** Every public link that exists now (the Dev Servers page). */
  publicLinks(): Promise<HardenPublicLinks>;
  /** Where a running session could continue ("Continue on …", C10), and its handoff links. */
  handoffOptions(sessionId: string): Promise<HardenHandoffOptions>;
  /**
   * Every uncommitted path a handoff's `wip:` commit could take, for the person to confirm (a
   * stopped sandbox is started to read them, which the answer says).
   */
  handoffChanges(
    sessionId: string,
    to: HardenHandoffTarget["backend"],
  ): Promise<HardenHandoffChanges>;
  /**
   * Continue the session on another place; 409 `uncommitted_changes` until told which paths to
   * commit, `changes_changed` when the files changed since they were listed.
   */
  startHandoff(sessionId: string, req: StartHardenHandoffInit): Promise<HardenHandoffResult>;
}

export function httpHardenSandboxesApi(http: Fetcher): HardenSandboxesApi {
  const base = "/harden/sandboxes";
  const view = (v: unknown) => HardenSandboxesSettingsView.parse(v);
  const live = (v: unknown) => HardenLiveSandboxes.parse(v);
  const credential = (key: string) => `${base}/settings/credentials/${encodeURIComponent(key)}`;
  const sandbox = (name: string) => `${base}/sandboxes/${encodeURIComponent(name)}`;
  const signIn = (v: unknown) => HardenSignInView.parse(v);
  const signInOf = (provider: string) => `${base}/sign-in/${encodeURIComponent(provider)}`;
  const signInOption = (provider: string, option: string) =>
    `${signInOf(provider)}/options/${encodeURIComponent(option)}`;
  const publicLink = (sessionId: string) =>
    `${base}/sessions/${encodeURIComponent(sessionId)}/public-link`;
  const linkState = (v: unknown) => HardenPublicLinkState.parse(v);
  return {
    settings: () => http.get(`${base}/settings`, view),
    saveSettings: (settings) => http.call("PUT", `${base}/settings`, settings, view),
    setCredential: (key, value) => http.call("PUT", credential(key), { value }, view),
    removeCredential: (key) => http.call("DELETE", credential(key), undefined, view),
    status: () => http.get(`${base}/status`, (v) => HardenSandboxesStatus.parse(v)),
    test: (backend) =>
      http.post(`${base}/test`, { backend }, (v) => HardenSandboxBackendStatus.parse(v)),
    sandboxes: () => http.get(`${base}/sandboxes`, live),
    stop: (backend, name) => http.post(`${sandbox(name)}/stop`, { backend }, live),
    repairMustStop: () =>
      http.post(`${base}/must-stop/repair`, {}, (v) => HardenMustStopRepairResult.parse(v)),
    securityHolds: () => http.get(`${base}/security-holds`, (v) => HardenSecurityHolds.parse(v)),
    liftSecurityHold: (sessionId) =>
      http.post(`${base}/security-holds/${encodeURIComponent(sessionId)}/dismiss`, {}, (v) =>
        HardenSecurityHolds.parse(v),
      ),
    repairSecurityHolds: () =>
      http.post(`${base}/security-holds/repair`, {}, (v) => HardenSecurityHolds.parse(v)),
    remove: (backend, name, force) =>
      http.post(`${sandbox(name)}/delete`, { backend, force }, (v) =>
        DeleteHardenSandboxResult.parse(v),
      ),
    placements: ({ projectId, provider, role }) => {
      const params = new URLSearchParams({ projectId });
      if (provider) params.set("provider", provider);
      if (role) params.set("role", role);
      return http.get(`${base}/placements?${params}`, (v) => HardenPlacements.parse(v));
    },
    sessionPlacement: (sessionId) =>
      http.get(`${base}/sessions/${encodeURIComponent(sessionId)}`, (v) =>
        HardenSessionPlacement.parse(v),
      ),
    compute: ({ from, to, projectId }) => {
      const params = new URLSearchParams({ from, to });
      if (projectId) params.set("projectId", projectId);
      return http.get(`${base}/compute?${params}`, (v) => HardenComputeReport.parse(v));
    },
    stats: (sessionId) =>
      http.get(`${base}/sessions/${encodeURIComponent(sessionId)}/stats`, (v) =>
        HardenSandboxStats.parse(v),
      ),
    startNewLedger: () =>
      http.post(`${base}/ledger/start-over`, {}, (v) => HardenLedgerStartOver.parse(v)),
    settleRun: (req) => http.post(`${base}/ledger/settle`, req, (v) => HardenBackendSpend.parse(v)),
    signIn: () => http.get(`${base}/sign-in`, signIn),
    setSignIn: (provider, option, value) =>
      http.call("PUT", signInOption(provider, option), { value }, signIn),
    removeSignIn: (provider, option) =>
      http.call("DELETE", signInOption(provider, option), undefined, signIn),
    setSignInUse: (provider, use) => http.call("PUT", `${signInOf(provider)}/use`, { use }, signIn),
    setSignInEndpoint: (provider, settings) =>
      http.call("PUT", `${signInOf(provider)}/endpoint`, { settings }, signIn),
    testSignIn: (provider, backend) =>
      http.post(`${signInOf(provider)}/test`, { backend }, (v) => HardenSignInTest.parse(v)),
    stopSignInHolders: (provider) =>
      http.post(`${signInOf(provider)}/stop-sandboxes`, {}, (v) => HardenSignInStopped.parse(v)),
    protection: (projectId, refresh) =>
      http.get(
        `${base}/projects/${encodeURIComponent(projectId)}/protection${refresh ? "?refresh=1" : ""}`,
        (v) => HardenRepoProtection.parse(v),
      ),
    prepareStatus: (backend) =>
      http.get(`${base}/prepare?backend=${encodeURIComponent(backend)}`, (v) =>
        HardenPrepareStatus.parse(v),
      ),
    prepare: (backend) =>
      http.post(`${base}/prepare`, { backend }, (v) => HardenPrepareStatus.parse(v)),
    setKeyDelivery: (provider, mode) =>
      http.call("PUT", `${signInOf(provider)}/delivery`, { mode }, signIn),
    runnerLog: (backend, name) =>
      http.get(`${sandbox(name)}/log?backend=${encodeURIComponent(backend)}`, (v) =>
        HardenRunnerLog.parse(v),
      ),
    publicLinkState: (sessionId) => http.get(publicLink(sessionId), linkState),
    makePublicLink: (sessionId) =>
      http.post(publicLink(sessionId), { confirm: true }, (v) => HardenPublicLinkMade.parse(v)),
    revokePublicLink: (sessionId) =>
      http.call("DELETE", publicLink(sessionId), undefined, linkState),
    publicLinks: () => http.get(`${base}/public-links`, (v) => HardenPublicLinks.parse(v)),
    handoffOptions: (sessionId) =>
      http.get(`${base}/sessions/${encodeURIComponent(sessionId)}/handoff`, (v) =>
        HardenHandoffOptions.parse(v),
      ),
    handoffChanges: (sessionId, to) =>
      http.post(`${base}/sessions/${encodeURIComponent(sessionId)}/handoff/changes`, { to }, (v) =>
        HardenHandoffChanges.parse(v),
      ),
    startHandoff: (sessionId, req) =>
      http.post(`${base}/sessions/${encodeURIComponent(sessionId)}/handoff`, req, (v) =>
        HardenHandoffResult.parse(v),
      ),
  };
}
