import {
  DenNewProjectRequest,
  type DenNewProjectResult,
  DenResumeRequest,
  DenStopRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { isSettingUp } from "../services/den/setting-up";
import { jsonBody } from "./validate";

/**
 * `/api/den` (§13): every factory project's work today, in one answer (`DenSnapshot`), and the
 * Den's stop and start of all of them, or of the one it shows; and a new project, which its
 * project manager then sets up with the person (`renderProjectDigest`).
 */
export function denRoutes(s: AppServices) {
  return new Hono()
    .get("/", (c) => c.json(s.den.snapshot()))
    .post("/projects", jsonBody(DenNewProjectRequest), async (c) => {
      const { id, name } = await s.factorySetup.createApp(c.req.valid("json"));
      const others = s.settings.get().den.settingUp.filter((other) => isSettingUp(s, other));
      s.settings.update({ den: { settingUp: [...others, id] } });
      return c.json<DenNewProjectResult>({ id, name });
    })
    .post("/stop", jsonBody(DenStopRequest), async (c) => {
      const { mode, projectId } = c.req.valid("json");
      return c.json(await s.denSwitches.stop(mode, projectId));
    })
    .post("/resume", jsonBody(DenResumeRequest), async (c) =>
      c.json(await s.denSwitches.resume(c.req.valid("json").projectId)),
    );
}
