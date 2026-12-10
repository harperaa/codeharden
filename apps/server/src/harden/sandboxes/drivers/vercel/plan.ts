import {
  type CloudAccountPlan,
  type CloudPlanId,
  effectiveCloudPlan,
  VERCEL_MAX_RUN_MS,
} from "@codeden/contracts";
import type { VercelPlan } from "./port";

/**
 * The team's plan (Vercel's `billing.plan`): read at each check of the backend, or stated by a
 * person on the card while it can't be read (review of the first Vercel sessions, 2026-12-01).
 * It sets data transfer's price (included on Hobby and Pro) and the longest run (45 minutes on
 * Hobby, 24 hours on Pro and Enterprise). With neither, the driver stays cautious: transfer at
 * the region's rate and Hobby's 45 minutes.
 */

const PLANS: readonly { id: Exclude<VercelPlan, null>; label: string }[] = [
  { id: "hobby", label: "Hobby" },
  { id: "pro", label: "Pro" },
  { id: "enterprise", label: "Enterprise" },
];

const EFFECT =
  "Sets how data transfer is priced (included on Hobby and Pro) and the longest run (45 minutes on Hobby, 24 hours on Pro and Enterprise).";

/** A stated plan the driver knows; anything else counts as not stated. */
export function vercelPlanOf(id: string | null | undefined): VercelPlan {
  return PLANS.find((p) => p.id === id)?.id ?? null;
}

/** The plan read failed: Vercel's HTTP status from both calls that return it. */
export class VercelPlanUnread extends Error {
  constructor(readonly statuses: number[]) {
    super(`Vercel didn't return the team's plan (${statuses.join(", ")})`);
  }
}

const API = "https://api.vercel.com";

const planIn = (body: unknown): VercelPlan =>
  vercelPlanOf((body as { billing?: { plan?: unknown } } | null)?.billing?.plan as string);

/**
 * The team's plan from Vercel's REST API, by the two documented calls whose answers carry
 * `billing.plan` (read 2026-12-01): "Get a Team" (`GET /v2/teams/{teamId}`), then, when that is
 * refused, "List all teams" (`GET /v2/teams`), the team found by its id. Neither documents the
 * scope it needs; Vercel's token page says a project-scoped token "denies any request to …
 * a team-level resource". Team- and project-scoped tokens need no `teamId` query parameter, and
 * the team is in the first call's path. Throws `VercelPlanUnread` with both statuses.
 */
export async function readVercelPlan(
  fetcher: typeof fetch,
  creds: { token: string; teamId: string },
): Promise<VercelPlan> {
  const headers = { authorization: `Bearer ${creds.token}` };
  const one = await fetcher(`${API}/v2/teams/${encodeURIComponent(creds.teamId)}`, { headers });
  if (one.ok) {
    const plan = planIn(await one.json());
    if (plan) return plan;
  }
  const all = await fetcher(`${API}/v2/teams?limit=100`, { headers });
  if (all.ok) {
    const teams = ((await all.json()) as { teams?: unknown[] } | null)?.teams ?? [];
    const team = teams.find((t) => (t as { id?: unknown } | null)?.id === creds.teamId);
    const plan = planIn(team ?? null);
    if (plan) return plan;
  }
  throw new VercelPlanUnread([one.status, all.status]);
}

/** Why the plan couldn't be read, in words a person can act on; never a credential. */
export function planFailureText(error: unknown): string {
  if (error instanceof VercelPlanUnread) {
    const refused = error.statuses.some((s) => s === 401 || s === 403);
    return refused
      ? `Vercel refused to show the team's details to this token (${error.statuses.join(", ")}). A token scoped to one project, or a project's OIDC token, can't read them.`
      : `Vercel didn't return the team's details (${error.statuses.join(", ")}).`;
  }
  return "Vercel's answer had no plan in it, or it couldn't be reached.";
}

/** What the plan read last, and why it failed when it did. */
export class VercelPlanState {
  private read: VercelPlan = null;
  private failure: string | null = null;

  constructor(private readonly stated: () => string | null | undefined) {}

  /** Record a check's read: the plan, or why it couldn't be read. */
  record(result: { plan: VercelPlan } | { error: unknown }): void {
    if ("plan" in result && result.plan) {
      this.read = result.plan;
      this.failure = null;
      return;
    }
    this.read = null;
    this.failure = "error" in result ? planFailureText(result.error) : planFailureText(null);
  }

  /** The plan in use: the read one, else the stated one, else null (cautious). */
  effective(): VercelPlan {
    return vercelPlanOf(effectiveCloudPlan(this.read, this.statedPlan()).effective);
  }

  private statedPlan(): CloudPlanId | null {
    return vercelPlanOf(this.stated());
  }

  /** The card's view of it. */
  view(): CloudAccountPlan {
    const stated = this.statedPlan();
    const { effective, source } = effectiveCloudPlan(this.read, stated);
    return {
      options: PLANS.map((p) => ({ ...p })),
      read: this.read,
      readFailure: this.read ? null : this.failure,
      stated,
      effective,
      source,
      effect: EFFECT,
    };
  }
}

/** "Pro plan (stated by you): runs up to 24 h", the check's line about the account. */
export function planDetailText(plan: VercelPlan, source: CloudAccountPlan["source"]): string {
  if (plan === null) {
    return "Reached Vercel; its plan couldn't be read (runs are capped at 45 minutes and data transfer is priced at the region's rate until it is read or you state it)";
  }
  const runs = plan === "hobby" ? VERCEL_MAX_RUN_MS.hobby : VERCEL_MAX_RUN_MS.pro;
  const cap = runs >= 3_600_000 ? `${runs / 3_600_000} h` : `${runs / 60_000} minutes`;
  const name = PLANS.find((p) => p.id === plan)?.label ?? plan;
  return `${name} plan${source === "stated" ? " (stated by you)" : ""}: runs up to ${cap}`;
}
