import type { HardenSecurityHolds } from "@codeden/contracts";
import { Hono } from "hono";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { ServiceError } from "../../services/errors";
import type { SecurityHolds } from "./security-holds";
import { HardenSandboxService } from "./wrapper";

/**
 * Security holds (F1) under `/api/harden/sandboxes`: behind the same sign-in as every other route,
 * which takes the install token or a person's sign-in and never a session's MCP token, so no
 * agent tool reaches them (there is no MCP tool for them either). Any device sees the holds;
 * lifting one, or repairing an unreadable holds file, is this computer only (the service refuses
 * another device again).
 */
export function hardenSecurityHoldRoutes(s: AppServices) {
  const holds = (): SecurityHolds => {
    const found = s.sandboxes instanceof HardenSandboxService ? s.sandboxes.holds : null;
    if (!found) throw new ServiceError(404, "not_found", "Security holds aren't available here");
    return found;
  };
  return new Hono()
    .get("/security-holds", (c) => c.json<HardenSecurityHolds>(holds().view(isRemoteRequest(c))))
    .post("/security-holds/repair", (c) =>
      c.json<HardenSecurityHolds>(holds().repair(isRemoteRequest(c))),
    )
    .post("/security-holds/:sessionId/dismiss", (c) =>
      c.json<HardenSecurityHolds>(holds().dismiss(c.req.param("sessionId"), isRemoteRequest(c))),
    );
}
