import {
  HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
  type ProdPreviewInstance,
  type ProdPreviewLink,
  type ProdPreviewList,
  type ProdPreviewLog,
  type ProdPreviewPlan,
  type ProdPreviewRepositoryConfirmed,
  ProdPreviewSettings,
  type ProdPreviewState,
  SetProdPreviewProjectRequest,
  StartProdPreviewRequest,
  StopProdPreviewRequest,
} from "@codeden/contracts";
import { portIsFree, spawnPreview } from "@codeden/providers";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { conflict, forbidden } from "../../services/errors";
import { runTool } from "../../services/exec";
import { isRemoteRunner } from "../../services/runner-port";
import { ConfirmedRepositories, firstGithubRecord } from "./base-repository";
import { localConfirmFor } from "./confirm";
import { groupExec } from "./group-exec";
import { processAlive } from "./home";
import { previewHome, releasedProjects, setProjectAutomatic } from "./instance";
import { sweepLeftovers } from "./leftovers";
import { type ProdPreviewDeps, ProdPreviewService } from "./service";
import { ProdPreviewSettingsStore } from "./settings";

/** One service per running app, made on first use; test seams through `overrides`. */
const services = new WeakMap<AppServices, ProdPreviewService>();
const settingsStores = new WeakMap<AppServices, ProdPreviewSettingsStore>();

function settingsOf(s: AppServices): ProdPreviewSettingsStore {
  let store = settingsStores.get(s);
  if (!store) {
    store = new ProdPreviewSettingsStore(s.paths.home);
    settingsStores.set(s, store);
  }
  return store;
}

export function prodPreviewOf(
  s: AppServices,
  overrides: Partial<ProdPreviewDeps> = {},
): ProdPreviewService {
  let service = services.get(s);
  if (!service) {
    service = new ProdPreviewService({
      appHome: s.paths.home,
      settings: settingsOf(s),
      confirm: localConfirmFor(process.platform, runTool),
      exec: groupExec,
      session: (id) => s.sessionRepo.find(id)?.session,
      project: (id) => s.projects.get(id),
      sandboxed: (id) => isRemoteRunner(s.runners.forSession(id)),
      issueTrust: (project, number) => s.automations.triage.issueAuthorTrust(project, number),
      record: { store: s.store, repo: s.sessionRepo },
      keychain: () => s.secrets.backend === "keyring",
      portFree: portIsFree,
      platform: process.platform,
      env: process.env,
      pid: process.pid,
      spawn: spawnPreview,
      fetch: (input, init) => fetch(input, init),
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      alive: processAlive,
      readyTimeoutMs: 120_000,
      stopGraceMs: 5_000,
      // What a crash of this app left behind, and homes kept from a copy while copies are off;
      // starts wait for it (no start's home is swept).
      sweep: () =>
        sweepLeftovers({
          appHome: s.paths.home,
          alive: processAlive,
          fetch,
          copyAvailable: HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
        }),
      githubToken: async () => (await s.github.auth.token())?.value ?? null,
      firstRecord: (projectId) => firstGithubRecord(s.db, projectId),
      repositories: new ConfirmedRepositories(s.paths.home),
      ...overrides,
    });
    services.set(s, service);
  }
  return service;
}

/** Inside a prod preview: its projects and whether each may work from GitHub by itself. */
function instanceView(s: AppServices, remote: boolean): ProdPreviewInstance {
  if (!previewHome()) return { preview: false, projects: [], remote };
  const released = new Set(releasedProjects());
  const projects = s.projects
    .list({ includeArchived: false })
    .map((p) => ({ projectId: p.id, name: p.name, automatic: released.has(p.id) }));
  return { preview: true, projects, remote };
}

/** The app is closing: its prod previews stop with it. */
export async function stopHardenProdPreviews(s: AppServices): Promise<void> {
  await services.get(s)?.quitAll();
}

/**
 * `/api/harden/prod-preview` (`docs/codeharden-prod-preview.md`). Behind the same sign-in as the
 * rest of `/api` (the install token or a person's sign-in, never a session's MCP token), so no
 * agent reaches it, and no MCP tool calls it. Starting and the link are for this computer only.
 */
export function hardenProdPreviewRoutes(s: AppServices) {
  const pp = () => prodPreviewOf(s);
  // Made shortly after the app starts, so what a crash left behind is swept without a visit.
  const timer = setTimeout(() => void pp(), 2_000);
  timer.unref?.();
  return new Hono()
    .get("/", (c) => c.json<ProdPreviewList>(pp().list(isRemoteRequest(c))))
    .get("/instance", (c) => c.json<ProdPreviewInstance>(instanceView(s, isRemoteRequest(c))))
    .put("/instance/projects/:id", jsonBody(SetProdPreviewProjectRequest), (c) => {
      if (isRemoteRequest(c)) {
        throw forbidden("This is set on the computer running the app.", "this_computer_only");
      }
      if (!previewHome()) throw conflict("This app isn't a prod preview.", "not_a_preview");
      const id = c.req.param("id");
      s.projects.get(id);
      setProjectAutomatic(id, c.req.valid("json").automatic);
      return c.json<ProdPreviewInstance>(instanceView(s, false));
    })
    .get("/settings", (c) => c.json<ProdPreviewSettings>(settingsOf(s).get()))
    .put("/settings", jsonBody(ProdPreviewSettings), async (c) =>
      c.json<ProdPreviewSettings>(await pp().setSettings(c.req.valid("json"), isRemoteRequest(c))),
    )
    .post("/projects/:id/confirm-repository", async (c) => {
      await pp().confirmRepository(c.req.param("id"), isRemoteRequest(c));
      return c.json<ProdPreviewRepositoryConfirmed>({ confirmed: true });
    })
    .get("/sessions/:id", (c) =>
      c.json<ProdPreviewState>(pp().state(c.req.param("id"), isRemoteRequest(c))),
    )
    .get("/sessions/:id/plan", async (c) =>
      c.json<ProdPreviewPlan>(
        // A dialog that is closed before the answer ends its checks: the Node adapter
        // (`@hono/node-server`, `createAdaptorServer` in `server.ts`) aborts the request's signal
        // when the connection closes before the response is written (its close handler on the
        // outgoing response). Without that, each check's git still ends at its own time limit.
        await pp().plan(c.req.param("id"), isRemoteRequest(c), c.req.raw.signal),
      ),
    )
    .post("/sessions/:id/start", jsonBody(StartProdPreviewRequest), async (c) =>
      c.json<ProdPreviewState>(
        await pp().start(
          c.req.param("id"),
          c.req.valid("json"),
          isRemoteRequest(c),
          c.req.raw.signal,
        ),
      ),
    )
    .post("/sessions/:id/stop", jsonBody(StopProdPreviewRequest), async (c) =>
      c.json<ProdPreviewState>(
        await pp().stop(c.req.param("id"), c.req.valid("json").deleteHome, isRemoteRequest(c)),
      ),
    )
    .get("/sessions/:id/log", (c) =>
      c.json<ProdPreviewLog>({ sessionId: c.req.param("id"), lines: pp().log(c.req.param("id")) }),
    )
    .post("/sessions/:id/link", (c) =>
      c.json<ProdPreviewLink>({ url: pp().link(c.req.param("id"), isRemoteRequest(c)) }),
    );
}
