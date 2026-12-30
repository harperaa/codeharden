import type { ActedForOwner } from "@codeden/contracts";
import { ToolError } from "../../mcp/define";
import type { AppServices } from "../../services/container";
import type { ActedEnv } from "./acted";

/**
 * The managers' changes go through the web app's own API routes (`controls.ts`), so every check a
 * person meets there applies to them as it is: the request schemas, the services' refusals and
 * what is only taken from this computer. Nothing is sent over the network and no token is used.
 */

interface Api {
  request(path: string, init: RequestInit, env: object): Response | Promise<Response>;
}

const apis = new WeakMap<AppServices, Api>();

/** The app's API, registered once when the server is made (`server.ts`). */
export function hardenOwnerApi(services: AppServices, api: Api): void {
  apis.set(services, api);
}

/** An address of no computer (TEST-NET-1): the routes take such a request as another device's. */
const OTHER_DEVICE_ADDRESS = "192.0.2.1";

export interface OwnerCall {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  /** Whether the owner's instruction was written on the computer running the app. */
  thisComputer: boolean;
  /** Under what a change is made, for a route that keeps it (`acted.ts`). */
  acted?: ActedForOwner;
}

/** Call a route as the page would; a refusal is the tool's error, in the route's own words. */
export async function callApi(services: AppServices, call: OwnerCall): Promise<unknown> {
  const api = apis.get(services);
  if (!api) throw new ToolError("The app isn't ready for this yet.");
  const res = await api.request(
    call.path,
    {
      method: call.method,
      ...(call.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(call.body) }),
    },
    {
      incoming: {
        socket: { remoteAddress: call.thisComputer ? "127.0.0.1" : OTHER_DEVICE_ADDRESS },
      },
      actedForOwner: call.acted,
    } satisfies ActedEnv & { incoming: object },
  );
  const text = await res.text();
  let value: unknown = null;
  try {
    value = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: only the status says what happened.
  }
  if (res.ok) return value;
  const message = (value as { error?: { message?: unknown } } | null)?.error?.message;
  throw new ToolError(
    `The app refused this${typeof message === "string" ? `: ${message}` : ` (${res.status}).`}`,
  );
}
