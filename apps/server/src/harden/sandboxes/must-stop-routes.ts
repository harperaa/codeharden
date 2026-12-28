import type { HardenMustStopRepairResult } from "@codeden/contracts";
import { Hono } from "hono";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { errorMessage, ServiceError } from "../../services/errors";
import { thisComputerOnly } from "./page-settings";
import { HardenSandboxService } from "./wrapper";

/**
 * `POST /api/harden/sandboxes/must-stop/repair` (final review of the fixes, minor 1): an
 * unreadable record of the sandboxes that must stop is set aside (renamed, never deleted) and a
 * new one started. This computer only: repairing it is what lets sandboxes be linked and resumed
 * again (after a tick confirms each recorded one stopped), so another device gets 403. Behind the
 * same sign-in as every other route, which never takes a session's MCP token.
 */
export function hardenMustStopRoutes(s: AppServices) {
  return new Hono().post("/must-stop/repair", (c) => {
    if (isRemoteRequest(c))
      throw thisComputerOnly("repairing the record of sandboxes that must stop");
    const book =
      s.sandboxes instanceof HardenSandboxService ? s.sandboxes.injection?.mustStop : null;
    if (!book) throw new ServiceError(404, "not_found", "Sandboxes aren't available here");
    try {
      return c.json<HardenMustStopRepairResult>({ book: book.repair() });
    } catch (error) {
      throw new ServiceError(
        500,
        "must_stop_repair_failed",
        `The record couldn't be set aside: ${errorMessage(error)}`,
      );
    }
  });
}
