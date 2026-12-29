import {
  type HardenPublicLinkMade,
  type HardenPublicLinkState,
  type HardenPublicLinks,
  MakeHardenPublicLink,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { ServiceError } from "../../services/errors";
import type { PublicLinks } from "./public-links";
import { HardenSandboxService } from "./wrapper";

/**
 * Public preview links (phase C9) under `/api/harden/sandboxes`: behind the same sign-in as every
 * other route, which takes the install token or a person's sign-in and never a session's MCP
 * token, so no agent reaches them; there is no MCP tool and no runner command that makes one.
 * Making one is this computer only (and the service refuses it again); any device may see and
 * revoke one. The made link is in the answer to the POST and nowhere else.
 */
export function hardenPublicLinkRoutes(s: AppServices) {
  const links = (): PublicLinks => {
    const found = s.sandboxes instanceof HardenSandboxService ? s.sandboxes.publicLinks : null;
    if (!found) throw new ServiceError(404, "not_found", "Public links aren't available here");
    return found;
  };
  return new Hono()
    .get("/public-links", (c) => c.json<HardenPublicLinks>(links().list()))
    .get("/sessions/:id/public-link", async (c) =>
      c.json<HardenPublicLinkState>(await links().state(c.req.param("id"), isRemoteRequest(c))),
    )
    .post("/sessions/:id/public-link", jsonBody(MakeHardenPublicLink), async (c) => {
      const made = await links().make(c.req.param("id"), isRemoteRequest(c));
      c.header("cache-control", "no-store");
      return c.json<HardenPublicLinkMade>(made);
    })
    .delete("/sessions/:id/public-link", async (c) =>
      c.json<HardenPublicLinkState>(await links().revoke(c.req.param("id"), isRemoteRequest(c))),
    );
}
