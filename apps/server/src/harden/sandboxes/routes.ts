import {
  CloudBackendId,
  DeleteHardenSandbox,
  type DeleteHardenSandboxResult,
  type HardenLiveSandboxes,
  type HardenPrepareStatus,
  type HardenRunnerLog,
  type HardenSandboxBackendStatus,
  type HardenSandboxesSettingsView,
  type HardenSandboxesStatus,
  PrepareHardenSandboxBackend,
  SetHardenSandboxCredential,
  SetHardenSandboxesSettings,
  StopHardenSandbox,
  TestHardenSandboxBackend,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { ServiceError } from "../../services/errors";
import { hardenComputeRoutes } from "./compute-routes";
import { hardenHandoffRoutes } from "./handoff/routes";
import { hardenMustStopRoutes } from "./must-stop-routes";
import { SandboxesPageLive } from "./page-live";
import { SandboxesPageSettings } from "./page-settings";
import { hardenPlacementRoutes } from "./placement-routes";
import { hardenPublicLinkRoutes } from "./public-link-routes";
import { readRunnerLog } from "./runner-log";
import { hardenSecurityHoldRoutes } from "./security-hold-routes";
import { hardenSignInRoutes, isSandboxBackend } from "./sign-in/routes";
import { HardenSandboxService } from "./wrapper";

/**
 * The page's two halves over the server's services; null without the fork's sandboxes. The
 * Dashboard's Delete goes through the same `live.remove` (`harden/dashboard/services-deps.ts`).
 */
export function hardenSandboxesPageOf(s: AppServices) {
  const sandboxes = s.sandboxes;
  if (!(sandboxes instanceof HardenSandboxService)) return null;
  return {
    settings: new SandboxesPageSettings({
      sandboxes,
      projects: () => s.projects.list(),
      session: (id) => s.sessionRepo.find(id)?.session,
      project: (id) => {
        try {
          return s.projects.get(id);
        } catch {
          return undefined;
        }
      },
      log: (message) => sandboxes.note(message),
    }),
    live: new SandboxesPageLive({
      sandboxes,
      session: (id) => s.sessionRepo.find(id)?.session,
      projects: () => s.projects.list({ includeArchived: true }),
      archive: async (id, opts) => (await s.worktreeCleanup.archive(id, opts)).worktree,
    }),
  };
}

/**
 * `/api/harden/sandboxes` (`docs/codeharden-cloud-sandboxes.md` §7), behind the same sign-in as
 * every other route; no agent reaches it (`/api` takes the install token or a person's sign-in,
 * never a session's MCP token). Credentials are set and removed on this computer only, and a
 * settings change from another device may only make sandboxes stricter (`access.ts`). Another
 * device sees everything, tests a backend and stops and deletes sandboxes.
 */
export function hardenSandboxRoutes(s: AppServices) {
  const page = () => {
    const found = hardenSandboxesPageOf(s);
    if (!found) throw new ServiceError(404, "not_found", "Sandboxes aren't available here");
    return found;
  };
  return new Hono()
    .get("/settings", async (c) =>
      c.json<HardenSandboxesSettingsView>(await page().settings.view(isRemoteRequest(c))),
    )
    .put("/settings", jsonBody(SetHardenSandboxesSettings), async (c) =>
      c.json<HardenSandboxesSettingsView>(
        await page().settings.save(c.req.valid("json"), isRemoteRequest(c)),
      ),
    )
    .put("/settings/credentials/:key", jsonBody(SetHardenSandboxCredential), async (c) =>
      c.json<HardenSandboxesSettingsView>(
        await page().settings.setCredential(
          c.req.param("key"),
          c.req.valid("json").value,
          isRemoteRequest(c),
        ),
      ),
    )
    .delete("/settings/credentials/:key", async (c) =>
      c.json<HardenSandboxesSettingsView>(
        await page().settings.removeCredential(c.req.param("key"), isRemoteRequest(c)),
      ),
    )
    .get("/status", async (c) => c.json<HardenSandboxesStatus>(await page().settings.status()))
    .post("/test", jsonBody(TestHardenSandboxBackend), async (c) =>
      c.json<HardenSandboxBackendStatus>(await page().settings.test(c.req.valid("json").backend)),
    )
    .get("/prepare", async (c) => {
      const backend = CloudBackendId.safeParse(c.req.query("backend"));
      if (!backend.success) throw new ServiceError(400, "bad_request", "Which backend?");
      return c.json<HardenPrepareStatus>(await page().settings.prepareStatus(backend.data));
    })
    .post("/prepare", jsonBody(PrepareHardenSandboxBackend), async (c) =>
      c.json<HardenPrepareStatus>(
        await page().settings.prepare(c.req.valid("json").backend, isRemoteRequest(c)),
      ),
    )
    .get("/sandboxes", async (c) =>
      c.json<HardenLiveSandboxes>(await page().live.list(isRemoteRequest(c))),
    )
    .post("/sandboxes/:name/stop", jsonBody(StopHardenSandbox), async (c) =>
      c.json<HardenLiveSandboxes>(
        await page().live.stop(
          c.req.valid("json").backend,
          c.req.param("name"),
          isRemoteRequest(c),
        ),
      ),
    )
    .get("/sandboxes/:name/log", async (c) => {
      const backend = CloudBackendId.safeParse(c.req.query("backend"));
      if (!backend.success) throw new ServiceError(400, "bad_request", "Which backend?");
      const sandboxes = s.sandboxes as HardenSandboxService;
      page();
      const log = await readRunnerLog(
        {
          sandboxes,
          known: async () => {
            const github = await s.github.auth.token().catch(() => null);
            return [
              ...(await sandboxes.signIn.knownValues()),
              ...(github?.value ? [github.value] : []),
            ];
          },
        },
        backend.data,
        c.req.param("name"),
      );
      return c.json<HardenRunnerLog>(log);
    })
    .post("/sandboxes/:name/delete", jsonBody(DeleteHardenSandbox), async (c) => {
      const { backend, force } = c.req.valid("json");
      return c.json<DeleteHardenSandboxResult>(
        await page().live.remove(backend, c.req.param("name"), force),
      );
    })
    .route("/", hardenPlacementRoutes(s))
    .route("/", hardenPublicLinkRoutes(s))
    .route("/", hardenSecurityHoldRoutes(s))
    .route("/", hardenHandoffRoutes(s))
    .route("/", hardenComputeRoutes(s))
    .route("/", hardenMustStopRoutes(s))
    .route(
      "/",
      hardenSignInRoutes(s, async (backend, name) => {
        if (!isSandboxBackend(backend)) return;
        await page().live.stop(backend as Parameters<SandboxesPageLive["stop"]>[0], name, false);
      }),
    );
}
