import { DASHBOARD_ACK_PATHS_MAX, type DashboardAckFile, redactSecrets } from "@codeden/contracts";
import { isTestFile } from "../../services/factory/policy";
import { hasUnusualCharacters } from "../unusual-paths";
import { protectedPaths, sensitiveAreas } from "./sensitive";

/**
 * The files a merge's "Protected and sensitive files" acknowledgement vouches for
 * (`docs/codeharden-dashboard.md`, "Actions and their guards"): every changed file that is
 * protected or in a sensitive area, each listed once, with why ("protected", the areas, "test"
 * for a test file in an area, "unusual characters"). One tick for the lot: a protected
 * `scripts/harden/` file that is also "CI and release" is vouched for once, not twice.
 *
 * A path is shown redacted; when redaction changed it, it is marked `hidden`, so two different
 * files never look the same without the dialog saying so. The first `DASHBOARD_ACK_PATHS_MAX`
 * are kept, and `count` says how many there are in all (more blocks Merge from here).
 */
export function ackFilesOf(
  paths: readonly string[],
  projectGlobs: readonly string[],
): { files: DashboardAckFile[]; count: number } {
  const files: DashboardAckFile[] = [];
  let count = 0;
  for (const path of paths) {
    const areas = sensitiveAreas([path]);
    const why = [
      ...(protectedPaths([path], projectGlobs).length ? ["protected"] : []),
      ...areas,
      ...(areas.length && isTestFile(path) ? ["test"] : []),
      ...(hasUnusualCharacters(path) ? ["unusual characters"] : []),
    ];
    if (why.length === 0 || (why.length === 1 && why[0] === "test")) continue;
    count++;
    if (files.length >= DASHBOARD_ACK_PATHS_MAX) continue;
    const shown = redactSecrets(path).slice(0, 300);
    files.push({ path: shown, why: why.slice(0, 10), ...(shown !== path ? { hidden: true } : {}) });
  }
  return { files, count };
}
