import { type OwnerGrant, OwnerGrantsResponse } from "@codeden/contracts";
import type { Fetcher } from "./http";

/** The live owner grants, and ending one (`docs/codeharden-owner-grants.md`). */
export interface OwnerGrantsApi {
  list(): Promise<OwnerGrantsResponse>;
  /** Ends the grant and the ones passed on from it; answers with what is still live. */
  end(grantId: string): Promise<OwnerGrantsResponse>;
}

export function httpOwnerGrantsApi(http: Fetcher): OwnerGrantsApi {
  const base = "/harden/owner-grants";
  const parse = (v: unknown) => OwnerGrantsResponse.parse(v);
  return {
    list: () => http.get(base, parse),
    end: (id) => http.post(`${base}/${encodeURIComponent(id)}/end`, {}, parse),
  };
}

/** What the mock client shows: a grant of the orchestrator, and its part passed on to a PM. */
function sampleGrants(): OwnerGrant[] {
  const grant: OwnerGrant = {
    id: "grant-export",
    holder: { role: "orchestrator" },
    projectIds: ["p-storefront"],
    quote: "Fix the CSV export and release it. Change what you need to on the way.",
    askedFor: null,
    purpose: "Fix the CSV export, then cut the release",
    covers: ["merge", "release", "settings", "approvals"],
    parentId: null,
    thisComputer: true,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
    endedAt: null,
    endedBy: null,
  };
  const passed: OwnerGrant = {
    ...grant,
    id: "grant-export-pm",
    holder: { role: "pm", projectId: "p-storefront" },
    purpose: "Fix the CSV export",
    covers: ["merge", "approvals"],
    parentId: grant.id,
  };
  return [passed, grant];
}

/** The mock client's grants, kept in memory. */
export function mockOwnerGrantsApi(grants: OwnerGrant[] = sampleGrants()): OwnerGrantsApi {
  let live = grants;
  return {
    list: async () => ({ grants: live }),
    end: async (id) => {
      live = live.filter((g) => g.id !== id && g.parentId !== id);
      return { grants: live };
    },
  };
}
