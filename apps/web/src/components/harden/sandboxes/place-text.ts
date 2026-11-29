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

/** "$0.31 so far (estimated)", when the backend reported or estimated it. */
export function costText(place: Pick<HardenSessionPlace, "costUsd" | "costSource">): string | null {
  if (place.costUsd === null) return null;
  const amount = `$${place.costUsd.toFixed(2)} so far`;
  return place.costSource === "estimated" ? `${amount} (estimated)` : amount;
}

/** The header chip's words: "Scripted sandboxes · iad1 · 21 h left". */
export function chipText(place: HardenSessionPlace, now: number): string {
  return [place.label, place.region, timeLeft(place.runExpiresAt, now)].filter(Boolean).join(" · ");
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
