import {
  VerificationGlobalLessonAction,
  VerificationGlobalLessonActionBody,
  VerificationGlobalLessonConfirm,
  VerificationSharedCheckDecisionBody,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import type { AppServices } from "../../services/container";
import { badRequest } from "../../services/errors";
import { learningOf, sharedOf, thisComputer } from "./learning-routes";

/**
 * Lessons and checks across projects (phase 6): the "All projects" block's Shared lines and a
 * person's actions on them, under `/api/harden/dashboard/verification`. Every action is this
 * computer's only, and no MCP tool reaches any of them: a lesson reaches another project's prompts
 * only after a person confirmed it here.
 */
export function sharedRoutes(s: AppServices) {
  return new Hono()
    .get("/shared", (c) => c.json(sharedOf(s).view()))
    .post("/shared/lessons", jsonBody(VerificationGlobalLessonConfirm), (c) => {
      thisComputer(c, "Lessons are used in all projects only");
      const body = c.req.valid("json");
      return c.json(sharedOf(s).confirm(body.candidate, body.text));
    })
    .post("/shared/lessons/:id/:action", jsonBody(VerificationGlobalLessonActionBody), (c) => {
      thisComputer(c, "Global lessons are retired, restored and withdrawn");
      const action = VerificationGlobalLessonAction.safeParse(c.req.param("action"));
      if (!action.success) throw badRequest("retire, restore or withdraw", "bad_action");
      const { projectId } = c.req.valid("json");
      if (projectId) s.projects.get(projectId);
      return c.json(sharedOf(s).lessonAction(c.req.param("id"), action.data, projectId));
    })
    .post(
      "/projects/:id/shared-checks/:proposalId/decision",
      jsonBody(VerificationSharedCheckDecisionBody),
      (c) => {
        thisComputer(c, "Shared checks are decided");
        const id = c.req.param("id");
        s.projects.get(id);
        sharedOf(s).decide(id, c.req.param("proposalId"), c.req.valid("json"));
        return c.json(learningOf(s).view(id));
      },
    );
}
