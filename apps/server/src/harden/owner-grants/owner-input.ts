import type { UserInput } from "@codeden/contracts";
import type { Context } from "hono";
import { isRemoteRequest } from "../../security";

/**
 * A message the user sends through the app, marked by the server as theirs and with whether it
 * was written on this computer (`UserInput.fromThisComputer`). Every route that takes a message
 * from the user calls it: a message without the mark is never the owner's instruction.
 */
export function hardenOwnerInput(c: Context, input: UserInput): UserInput {
  return { ...input, fromThisComputer: !isRemoteRequest(c), sentAt: new Date().toISOString() };
}
