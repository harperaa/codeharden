import type {
  HardenPlacement,
  HardenPlacementFixPage,
  HardenSessionPlace,
} from "@codeden/contracts";
import { Box, Cloud, type LucideIcon, Monitor } from "lucide-react";

/** What the picker and the header chip say about a place, from its fields, never its id. */

/** The icon of a kind of place. */
export const PLACE_ICON: Record<HardenPlacement["where"], LucideIcon> = {
  "this-computer": Monitor,
  container: Box,
  cloud: Cloud,
};

/** "iad1 · 2 vCPU, 4 GB": a new sandbox's region and size there; null on this computer. */
export function placeDetail(place: Pick<HardenPlacement, "region" | "size">): string | null {
  const parts = [place.region, place.size?.label].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** "≈ $0.21 an hour while working", when the backend can estimate it. */
export function hourlyText(usd: number | null): string | null {
  if (usd === null) return null;
  return `≈ $${usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)} an hour while working`;
}

/** The tooltip line about a sandbox's outbound network, where the backend controls it. */
export function networkText(network: HardenPlacement["network"]): string | null {
  if (network === "restricted")
    return "Web access: GitHub, package registries and provider APIs only (data can still be sent through them)";
  if (network === "open") return "Web access: the open internet";
  return null;
}

/** "21 h left", "40 min left", "Run ending": the time left in a run that has a cap. */
export function timeLeft(runExpiresAt: string | null, now: number): string | null {
  if (!runExpiresAt) return null;
  const ms = Date.parse(runExpiresAt) - now;
  if (!Number.isFinite(ms)) return null;
  if (ms <= 60_000) return "Run ending";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours < 10 && rest > 0 ? `${hours} h ${rest} min left` : `${hours} h left`;
}

/** "$0.31", "$0.012": cents below a dime keep a third digit, so a light session isn't "$0.01". */
function usd(n: number): string {
  return `$${n > 0 && n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;
}

type CostFields = Pick<
  HardenSessionPlace,
  "costUsd" | "costSource" | "state" | "transferUsd" | "storageUsd"
>;

/**
 * The sandbox's compute cost, apart from the model's tokens: "≈ $0.012 compute so far" while
 * it runs, "≈ $0.012 compute" once it stopped (what was booked); "≈" unless the provider
 * reported dollars. Null when nothing is booked yet.
 */
export function costText(place: CostFields): string | null {
  if (place.costUsd === null) return null;
  const amount = `${place.costSource === "reported" ? "" : "≈ "}${usd(place.costUsd)} compute`;
  return place.state === "running" ? `${amount} so far` : amount;
}

/**
 * The chip's tooltip about cost: what the compute figure is and what it includes, and that
 * the model's tokens are counted in the usage chip beside it, not here.
 */
export function costTitle(place: CostFields): string {
  const tokens = "Model tokens are counted separately, in the usage chip beside it.";
  if (place.costUsd === null) return `Compute cost: nothing booked yet. ${tokens}`;
  const parts = [
    place.transferUsd ? `${usd(place.transferUsd)} data transfer` : null,
    place.storageUsd ? `${usd(place.storageUsd)} snapshot storage of its kept disk` : null,
  ].filter(Boolean);
  const how =
    place.costSource === "reported"
      ? "as the provider reported it"
      : "an estimate from its run time, CPU and memory at the price table's list prices";
  const includes = parts.length > 0 ? `, including ${parts.join(" and ")}` : "";
  return `Sandbox compute ${usd(place.costUsd)}: ${how}${includes}. ${tokens}`;
}

/**
 * The header chip's two parts: where ("Vercel Sandbox · iad1 · 21 h left"), which may be cut
 * short, and its compute ("≈ $0.012 compute so far"), which never is.
 */
export function chipParts(
  place: HardenSessionPlace,
  now: number,
): { where: string; cost: string | null } {
  const where = [place.label, place.region, timeLeft(place.runExpiresAt, now)]
    .filter(Boolean)
    .join(" · ");
  return { where, cost: costText(place) };
}

/** The header chip's words: "Vercel Sandbox · iad1 · 21 h left · ≈ $0.012 compute so far". */
export function chipText(place: HardenSessionPlace, now: number): string {
  const { where, cost } = chipParts(place, now);
  return cost ? `${where} · ${cost}` : where;
}

/** Where a fix is done, as a link into the app; null when it isn't on one of its pages. */
export function fixLink(
  page: HardenPlacementFixPage | null,
  projectId: string | null,
):
  | { to: "/settings/$section"; params: { section: string } }
  | { to: "/projects/$projectId"; params: { projectId: string } }
  | null {
  if (page === "sandboxes") return { to: "/settings/$section", params: { section: "sandboxes" } };
  if (page === "project" && projectId) {
    return { to: "/projects/$projectId", params: { projectId } };
  }
  return null;
}
