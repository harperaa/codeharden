import { type ActedForOwner, redactSecrets } from "@codeden/contracts";
import type { Context } from "hono";
import type { Authority } from "./grants";

/** Under what a manager acts, as it is kept beside what it did. */
export function actedFor({ manager, grant, quote }: Authority): ActedForOwner {
  return {
    role: manager.holder.role,
    sessionId: manager.session.id,
    grantId: grant?.id ?? null,
    quote: redactSecrets(quote).slice(0, 2000),
  };
}

/** Set by `api-bridge.ts` on the call it makes inside the app; no request from outside has it. */
export interface ActedEnv {
  actedForOwner?: ActedForOwner | undefined;
}

/** The manager behind a route's call, when it is one; a person's own request has none. */
export function actedForOwner(c: Pick<Context, "env">): ActedForOwner | undefined {
  return (c.env as ActedEnv | undefined)?.actedForOwner;
}
