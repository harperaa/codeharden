import {
  type CloudBackendId,
  DeleteHardenSandboxResult,
  type HardenComputeQuery,
  HardenComputeReport,
  HardenLedgerStartOver,
  type HardenLiveSandbox,
  HardenLiveSandboxes,
  HardenPlacements,
  type HardenPlacementsQueryInit,
  HardenSandboxBackendStatus,
  HardenSandboxesSettingsView,
  HardenSandboxesStatus,
  type HardenSandboxSecretKey,
  HardenSandboxStats,
  HardenSessionPlacement,
  type SetHardenSandboxesSettings,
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
}

export function httpHardenSandboxesApi(http: Fetcher): HardenSandboxesApi {
  const base = "/harden/sandboxes";
  const view = (v: unknown) => HardenSandboxesSettingsView.parse(v);
  const live = (v: unknown) => HardenLiveSandboxes.parse(v);
  const credential = (key: string) => `${base}/settings/credentials/${encodeURIComponent(key)}`;
  const sandbox = (name: string) => `${base}/sandboxes/${encodeURIComponent(name)}`;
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
  };
}
