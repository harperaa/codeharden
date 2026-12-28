import {
  type HardenPlacements,
  HardenPlacementsQuery,
  type HardenSessionPlacement,
} from "@codeden/contracts";
import { Hono } from "hono";
import { queryOf } from "../../routes/validate";
import type { AppServices } from "../../services/container";
import { notFound, ServiceError } from "../../services/errors";
import { HardenPlacementsView } from "./placements";
import { HardenSessionPlaces } from "./session-place";
import { HardenSandboxService } from "./wrapper";

/** The picker's views over the server's sandboxes; refused without the fork's sandboxes. */
function viewsOf(s: AppServices) {
  const sandboxes = s.sandboxes;
  if (!(sandboxes instanceof HardenSandboxService)) {
    throw new ServiceError(404, "not_found", "Sandboxes aren't available here");
  }
  const view = new HardenPlacementsView(sandboxes);
  return { view, places: new HardenSessionPlaces(sandboxes, view) };
}

/**
 * The "Runs on" picker's routes (`docs/codeharden-cloud-sandboxes.md` §8), under
 * `/api/harden/sandboxes`: read-only, for any signed-in device. A session's place is chosen with
 * its start (`hardenPlacement` on `POST /api/sessions`, checked by the server), and where the next
 * sessions of a project start is upstream's project setting (`PATCH /api/projects/:id`).
 */
export function hardenPlacementRoutes(s: AppServices) {
  /** A provider as the home runner loaded it: whether it needs a sign-in a sandbox lacks. */
  const provider = (id: string | undefined) =>
    id ? s.runner.providers().find((p) => p.id === id) : undefined;

  return new Hono()
    .get("/placements", queryOf(HardenPlacementsQuery), async (c) => {
      const query = c.req.valid("query");
      const project = s.projects.get(query.projectId);
      const body: HardenPlacements = await viewsOf(s).view.list(project, {
        provider: provider(query.provider),
        providerId: query.provider,
        role: query.role,
      });
      return c.json(body);
    })
    .get("/sessions/:id", async (c) => {
      const session = s.sessionRepo.find(c.req.param("id"))?.session;
      if (!session) throw notFound("No such session", "session_not_found");
      const project = session.projectId ? s.projects.get(session.projectId) : null;
      const { view, places } = viewsOf(s);
      const next = await view.list(project, {
        provider: provider(session.provider),
        providerId: session.provider,
        role: session.role,
      });
      const body: HardenSessionPlacement = {
        place: await places.place(session, project),
        next,
        pageDefault: view.pageDefault(next.placements),
      };
      return c.json(body);
    });
}
