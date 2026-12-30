import { TutorialAnswerRequest, type TutorialResponse } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { jsonBody } from "./validate";

/**
 * `/api/tutorial` (§13): the factory tutorial. `open` makes the offer, or goes on with the one
 * that was put aside, and creates nothing; `answer` is the person's own answer to the step it
 * names (409 `tutorial_moved_on` when the tutorial isn't there any more). Reading it says that
 * someone has it open, which is what keeps it up to date (`TutorialService.read`).
 */
export function tutorialRoutes({ tutorial }: AppServices) {
  return new Hono()
    .get("/", (c) => c.json<TutorialResponse>({ tutorial: tutorial.read() }))
    .post("/open", async (c) => c.json<TutorialResponse>({ tutorial: await tutorial.open() }))
    .post("/answer", jsonBody(TutorialAnswerRequest), async (c) =>
      c.json<TutorialResponse>({ tutorial: await tutorial.answer(c.req.valid("json")) }),
    );
}
