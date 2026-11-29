import {
  type CloudRunnerSnapshot,
  VERCEL_DEFAULT_REGION,
  VERCEL_REGION_RATES,
} from "@codeden/contracts";
import type { CloudStoredSnapshot } from "../../driver";
import type { VercelClient, VercelPlan } from "./port";

/**
 * What Vercel stores and charges beyond runs (review of C7, I3 and M6): snapshot storage ($0.08
 * a GB-month in every region, Pro) and, on Enterprise, data transfer at the region's rate.
 */

/** A sandbox's disk (Vercel's documented 64 GB): the most a snapshot of it can hold. */
export const VERCEL_DISK_BYTES = 64 * 1024 ** 3;

/**
 * Every created snapshot of this install's sandboxes (a persistent sandbox keeps its disk in one
 * at each stop) and of its runner images, with the size Vercel reports; a size it doesn't report
 * is booked at the disk's.
 */
export async function vercelStorage(
  client: VercelClient,
  sandboxes: string[],
  runnerImages: CloudRunnerSnapshot[],
): Promise<CloudStoredSnapshot[]> {
  const out: CloudStoredSnapshot[] = [];
  for (const name of sandboxes) {
    for (const snap of await client.snapshots(name)) {
      if (snap.status !== "created") continue;
      out.push({
        id: snap.id,
        sandbox: name,
        region: snap.region,
        bytes: snap.sizeBytes,
        boundBytes: VERCEL_DISK_BYTES,
        createdAt: snap.createdAt ?? 0,
      });
    }
  }
  for (const image of runnerImages) {
    const snap = await client.snapshot(image.image);
    if (snap && snap.status !== "created") continue;
    out.push({
      id: image.image,
      sandbox: null,
      region: snap?.region ?? image.region,
      bytes: snap?.sizeBytes ?? image.sizeBytes ?? null,
      boundBytes: VERCEL_DISK_BYTES,
      createdAt: Date.parse(image.createdAt) || 0,
    });
  }
  return out;
}

/**
 * Data transfer's rate on this team's plan: "Included in Flat Rate CDN" on Pro (and part of
 * Hobby's allowance, after which Hobby pauses rather than charges), the region's rate on
 * Enterprise; a plan that couldn't be read is priced as charged, never as free.
 */
export function vercelTransferGbUsd(plan: VercelPlan, region: string | null): number {
  if (plan === "pro" || plan === "hobby") return 0;
  const rate = VERCEL_REGION_RATES.find((r) => r.id === (region ?? VERCEL_DEFAULT_REGION));
  return rate?.transferGb ?? Math.max(...VERCEL_REGION_RATES.map((r) => r.transferGb));
}
