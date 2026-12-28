import {
  type HardenHandoffChanges,
  type HardenHandoffOptions,
  type HardenHandoffResult,
  ListHardenHandoffChanges,
  StartHardenHandoff,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../../routes/validate";
import type { AppServices } from "../../../services/container";
import { ServiceError } from "../../../services/errors";
import { HardenSandboxService } from "../wrapper";
import type { HardenHandoffs } from "./handoff";

/**
 * "Continue on …" (phase C10) under `/api/harden/sandboxes`: behind the same sign-in as every
 * other route, which takes the install token or a person's sign-in and never a session's MCP
 * token. There is no MCP tool and no runner command that starts one, so neither an agent nor
 * another session can hand a session over. `…/handoff/changes` lists what a `wip:` commit could
 * take, for the person to confirm (it may start a stopped sandbox to read them, so it is a POST).
 */
export function hardenHandoffRoutes(s: AppServices) {
  const handoffs = (): HardenHandoffs => {
    const found = s.sandboxes instanceof HardenSandboxService ? s.sandboxes.handoffs : null;
    if (!found) throw new ServiceError(404, "not_found", "Handoffs aren't available here");
    return found;
  };
  return new Hono()
    .get("/sessions/:id/handoff", async (c) =>
      c.json<HardenHandoffOptions>(await handoffs().options(c.req.param("id"))),
    )
    .post("/sessions/:id/handoff/changes", jsonBody(ListHardenHandoffChanges), async (c) =>
      c.json<HardenHandoffChanges>(
        await handoffs().changes(c.req.param("id"), c.req.valid("json")),
      ),
    )
    .post("/sessions/:id/handoff", jsonBody(StartHardenHandoff), async (c) =>
      c.json<HardenHandoffResult>(await handoffs().start(c.req.param("id"), c.req.valid("json"))),
    );
}
