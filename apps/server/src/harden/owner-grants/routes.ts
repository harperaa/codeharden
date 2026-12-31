import type { OwnerGrantsResponse, OwnerReleasesResponse } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../../services/container";
import { notFound } from "../../services/errors";
import { ownerReleasesOf } from "./releases";

/**
 * `/api/harden/owner-grants`: the live owner grants, and ending one, for the page. Behind the
 * same sign-in as the rest of `/api`, which takes no session's MCP token. There is no route that
 * makes one: a grant only comes from the owner's own message (`grants.ts`). Any of the owner's
 * devices may end one, since that only takes away.
 */
export function hardenOwnerGrantRoutes(s: AppServices) {
  const grants = () => s.orchestration.ownerGrants;
  return new Hono()
    .get("/", (c) => c.json<OwnerGrantsResponse>({ grants: grants().live() }))
    .get("/releases", (c) => {
      const { id } = s.projects.get(c.req.query("projectId") ?? "");
      return c.json<OwnerReleasesResponse>({ releases: ownerReleasesOf(s.db, id) });
    })
    .post("/:id/end", (c) => {
      if (grants().end(c.req.param("id"), "user").length === 0) {
        throw notFound("That grant has ended already.", "not_found");
      }
      return c.json<OwnerGrantsResponse>({ grants: grants().live() });
    });
}
