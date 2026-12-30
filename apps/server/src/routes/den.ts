import { DenStopRequest } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { jsonBody } from "./validate";

/**
 * `/api/den` (§13): every factory project's work today, in one answer (`DenSnapshot`), and the
 * Den's stop and start of all of them.
 */
export function denRoutes(s: AppServices) {
  return new Hono()
    .get("/", (c) => c.json(s.den.snapshot()))
    .post("/stop", jsonBody(DenStopRequest), async (c) =>
      c.json(await s.denSwitches.stop(c.req.valid("json").mode)),
    )
    .post("/resume", async (c) => c.json(await s.denSwitches.resume()));
}
