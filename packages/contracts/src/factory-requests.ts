import { z } from "zod";
import { Id } from "./common";
import { UserRequestRef } from "./input";

/**
 * Whose idea a piece of factory work was (§13, the Den): the user's message in the orchestrator's
 * chat that an issue was filed for. The orchestrator passes the request on to a project's PM, the
 * PM files the issue, and CodeDen carries the message's place along that way by itself
 * (`UserInput.askedFor`); the PM only says that an issue is what was asked for. Recorded only when
 * every step is certain, never worked out from similar text.
 *
 * It is a fact to show, not a permission: whether the factory works on the issue still follows
 * from its author (`WorkTrust`), as for any other issue.
 */
export const FactoryRequest = z.object({
  projectId: Id,
  issueNumber: z.int().positive(),
  askedFor: UserRequestRef,
});
export type FactoryRequest = z.infer<typeof FactoryRequest>;
