import {
  ProdPreviewInstance,
  ProdPreviewLink,
  ProdPreviewList,
  ProdPreviewLog,
  ProdPreviewPlan,
  ProdPreviewRepositoryConfirmed,
  ProdPreviewSettings,
  ProdPreviewState,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/** Prod preview (`/api/harden/prod-preview`, `docs/codeharden-prod-preview.md`). */
export interface ProdPreviewApi {
  list(): Promise<ProdPreviewList>;
  state(sessionId: string): Promise<ProdPreviewState>;
  /** What the confirmation shows before a start. */
  plan(sessionId: string): Promise<ProdPreviewPlan>;
  start(sessionId: string, req: StartProdPreviewRequest): Promise<ProdPreviewState>;
  stop(sessionId: string, deleteHome: boolean): Promise<ProdPreviewState>;
  log(sessionId: string): Promise<ProdPreviewLog>;
  /** The address with the preview's install token (this computer only). */
  link(sessionId: string): Promise<ProdPreviewLink>;
  /** Whether the credentials option is offered (off by default). */
  settings(): Promise<ProdPreviewSettings>;
  /** Switch it on or off (this computer only). */
  setSettings(settings: ProdPreviewSettings): Promise<ProdPreviewSettings>;
  /** Whether this app is itself a prod preview, and its projects' automatic work from GitHub. */
  instance(): Promise<ProdPreviewInstance>;
  /** Inside a prod preview: turn one project's automatic work from GitHub on or off. */
  setProjectAutomatic(projectId: string, automatic: boolean): Promise<ProdPreviewInstance>;
  /** Confirm a project's new repository; the person allows it in a dialog on their screen. */
  confirmRepository(projectId: string): Promise<ProdPreviewRepositoryConfirmed>;
}

export function httpProdPreviewApi(http: Fetcher): ProdPreviewApi {
  const base = "/harden/prod-preview";
  const s = (id: string) => `${base}/sessions/${encodeURIComponent(id)}`;
  return {
    list: () => http.get(base, (v) => ProdPreviewList.parse(v)),
    state: (id) => http.get(s(id), (v) => ProdPreviewState.parse(v)),
    plan: (id) => http.get(`${s(id)}/plan`, (v) => ProdPreviewPlan.parse(v)),
    start: (id, req) => http.post(`${s(id)}/start`, req, (v) => ProdPreviewState.parse(v)),
    stop: (id, deleteHome) =>
      http.post(`${s(id)}/stop`, { deleteHome }, (v) => ProdPreviewState.parse(v)),
    log: (id) => http.get(`${s(id)}/log`, (v) => ProdPreviewLog.parse(v)),
    link: (id) => http.post(`${s(id)}/link`, {}, (v) => ProdPreviewLink.parse(v)),
    settings: () => http.get(`${base}/settings`, (v) => ProdPreviewSettings.parse(v)),
    setSettings: (settings) =>
      http.call("PUT", `${base}/settings`, settings, (v) => ProdPreviewSettings.parse(v)),
    instance: () => http.get(`${base}/instance`, (v) => ProdPreviewInstance.parse(v)),
    setProjectAutomatic: (projectId, automatic) =>
      http.call(
        "PUT",
        `${base}/instance/projects/${encodeURIComponent(projectId)}`,
        { automatic },
        (v) => ProdPreviewInstance.parse(v),
      ),
    confirmRepository: (projectId) =>
      http.post(`${base}/projects/${encodeURIComponent(projectId)}/confirm-repository`, {}, (v) =>
        ProdPreviewRepositoryConfirmed.parse(v),
      ),
  };
}
