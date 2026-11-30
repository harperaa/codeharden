import {
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudCredentialField,
  VERCEL_DEFAULT_REGION,
  VERCEL_MAX_RUN_MS,
  VERCEL_REGION_RATES,
  VERCEL_SANDBOX_SDK_VERSION,
  VERCEL_SIZES,
} from "@codeden/contracts";
import type { VercelPlan } from "./port";

/**
 * What the Sandboxes page asks for Vercel, and what the account allows (design §5.1, §9.1): the
 * credential fields, the capabilities for the team's plan, and the test's wording. Vercel's own
 * docs name an access token for code that runs outside Vercel, with the team and project it
 * works in; the page's help says where to find each.
 */
export const VERCEL_CREDENTIALS: CloudCredentialField[] = [
  {
    key: "harden.vercel.token",
    label: "Access token",
    help: "Create one at vercel.com/account/tokens: scope it to the team that runs the sandboxes (the docs ask for a token \"with access to the team\") and give it an expiry. Only this computer's server uses it, for Vercel's API; it never enters a sandbox.",
    required: true,
  },
  {
    key: "harden.vercel.team-id",
    label: "Team ID",
    help: "Team › Settings › General › Team ID (starts with team_).",
    required: true,
  },
  {
    key: "harden.vercel.project-id",
    label: "Project ID",
    help: "A project of its own for CodeHarden's sandboxes keeps the bill easy to read: Project › Settings › General › Project ID (starts with prj_).",
    required: true,
  },
];

const paid = (plan: VercelPlan) => plan === "pro" || plan === "enterprise";

/**
 * What Vercel Sandbox can do (design §5.1, checked 2026-11-28): runs of 45 minutes on Hobby and
 * 24 hours on Pro (until the plan is read, the shorter), extendable; a stop keeps the disk;
 * usage after each run; up to 15 public ports with no access control; a domain allow-list that
 * changes on a running sandbox; credential brokering at its proxy; 19 regions, all priced; 1 vCPU
 * or an even count up to 4 (Hobby) or 8 (Pro), 2 GB each; x64.
 */
export function vercelCapabilities(plan: VercelPlan): CloudCapabilities {
  return {
    stdioLink: true,
    maxRunMs: paid(plan) ? VERCEL_MAX_RUN_MS.pro : VERCEL_MAX_RUN_MS.hobby,
    extendRun: true,
    stopKeeps: "disk",
    snapshots: true,
    fork: false,
    usage: { activeCpu: "after-run", memory: "after-run", network: "after-run", cost: "none" },
    processLogs: true,
    publicPorts: { max: 15, providerAuth: false },
    networkPolicy: "allow-list-live",
    credentialInjection: true,
    regions: VERCEL_REGION_RATES.map((r) => ({ id: r.id, label: `${r.label} (${r.id})` })),
    sizes: VERCEL_SIZES.filter((s) => paid(plan) || s.vcpus <= 4).map((s) => ({
      id: `${s.vcpus}vcpu`,
      vcpus: s.vcpus,
      memoryMb: s.memoryMb,
      label: `${s.vcpus} vCPU · ${s.memoryMb / 1024} GB`,
    })),
    arch: "x64",
  };
}

type Status = Omit<CloudBackendStatus, "backend" | "version">;

export const VERCEL_SDK_LABEL = `SDK ${VERCEL_SANDBOX_SDK_VERSION}`;

export const NOT_SET_UP: Status = {
  available: false,
  code: "not_configured",
  reason: "Its access token, team ID and project ID aren't all set",
  fix: "Set them on Settings › Sandboxes",
  detail: null,
};

/** The test's answer when Vercel answered with an error (`status`, its HTTP status). */
export function refused(status: number | null, reason: string): Status {
  if (status === 401 || status === 403) {
    return {
      available: false,
      code: "signed_out",
      reason: `Vercel refused the token (${status})`,
      fix: "Replace the access token, or check the team and project IDs",
      detail: null,
    };
  }
  return {
    available: false,
    code: "detect_failed",
    reason: `Vercel couldn't be reached: ${reason.slice(0, 300)}`,
    fix: null,
    detail: null,
  };
}

/**
 * An hour of work in a sandbox of `size` in `region` (null: the default, iad1), at that region's
 * Pro rates: every vCPU busy, plus its memory. Null for a region without a verified rate, which
 * is never offered.
 */
export function vercelHourlyUsd(
  size: { vcpus: number; memoryMb: number },
  region: string | null,
): number | null {
  const rate = VERCEL_REGION_RATES.find((r) => r.id === (region ?? VERCEL_DEFAULT_REGION));
  if (!rate) return null;
  const usd = size.vcpus * rate.cpuHour + (size.memoryMb / 1024) * rate.memoryGbHour;
  return Math.round(usd * 1e4) / 1e4;
}

/** What the test found about the account: its plan and run cap. */
export function planDetail(plan: VercelPlan): string {
  if (plan === null) {
    return "Reached Vercel; its plan couldn't be read (runs are capped at 45 minutes until it can)";
  }
  const runs = vercelCapabilities(plan).maxRunMs ?? 0;
  const cap = runs >= 3_600_000 ? `${runs / 3_600_000} h` : `${runs / 60_000} minutes`;
  return `${plan[0]?.toUpperCase()}${plan.slice(1)} plan: runs up to ${cap}`;
}
