import { ApiRequestError } from "@/lib/api";
import { NO_ANSWER } from "@/lib/server-there";
import { UNREACHABLE } from "../model/trouble";

/** Whether CodeDen didn't answer at all, rather than refusing what was asked. */
export const isUnreachable = (error: unknown): boolean =>
  !(error instanceof ApiRequestError) || NO_ANSWER.has(error.status);

/** Why something didn't get through, for the person: the server's own words, or that it is gone. */
export function reasonFor(error: unknown): Error {
  if (!isUnreachable(error)) return error as Error;
  return new Error(UNREACHABLE, { cause: error });
}
