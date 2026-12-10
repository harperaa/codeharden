import { PROD_PREVIEW_MAX, type ProdPreviewState } from "@codeden/contracts";
import type { ProdPreviewApi } from "../harden-prod-preview-api";

const MOCK =
  "The demo has no prod previews: they build a session's worktree on the computer running the app.";

const off = (sessionId: string): ProdPreviewState => ({
  sessionId,
  projectId: null,
  status: "off",
  steps: [],
  homeMode: null,
  credentials: false,
  port: null,
  url: null,
  version: null,
  branch: null,
  head: null,
  startedAt: null,
  message: null,
  logTail: [],
  keptHome: null,
  offered: false,
  unavailable: MOCK,
  remote: false,
});

/** The mock client's Prod preview: always off, with the reason; nothing can start. */
export function mockProdPreviewApi(): ProdPreviewApi {
  const refuse = async (): Promise<never> => {
    throw new Error(MOCK);
  };
  return {
    list: async () => ({ previews: [], max: PROD_PREVIEW_MAX, remote: false }),
    state: async (sessionId) => off(sessionId),
    plan: refuse,
    start: refuse,
    stop: async (sessionId) => off(sessionId),
    log: async (sessionId) => ({ sessionId, lines: [] }),
    link: refuse,
    settings: async () => ({ credentialsOption: false }),
    setSettings: async (settings) => settings,
    instance: async () => ({ preview: false, projects: [], remote: false }),
    setProjectAutomatic: refuse,
    confirmRepository: refuse,
  };
}
