import type { VerificationReleaseState } from "@codeden/contracts";
import { isBad } from "./checks";
import type { ReleaseFacts } from "./release";
import type { Step } from "./release-step";

/**
 * What to do about a release, by the step it stopped at. It names only what the repository has at
 * the release's commit: "Release CodeHarden" does all of it where that workflow exists; without
 * it npm is published from a terminal and "Desktop installers" does the rest.
 */
export function todoOf(
  f: Pick<ReleaseFacts, "tag" | "releaseWorkflow">,
  at: Step | undefined,
  state: VerificationReleaseState,
): string | null {
  const tag = f.tag.name;
  if (!at || (state !== "failed" && state !== "partly_published")) return null;
  if (at.id === "npm_latest") return `Check \`latest\` on npm and point it at ${tag}.`;
  const rerun = "Open the job, fix the cause and re-run its failed jobs on GitHub";
  if (at.group === "other") return `${rerun}.`;
  if (at.group === "checks" || at.id === "package_build") {
    return `Open the check and fix the cause on the branch. If it was a passing fault, re-run it; otherwise cut a new release: ${tag} keeps its commit.`;
  }
  // A job of a run failed: that run can go on.
  if (at.attempt !== null && isBad(at.state)) {
    return f.releaseWorkflow
      ? `${rerun}, or start "Release CodeHarden" again for ${tag}: it skips what is out.`
      : `${rerun}, or start "Desktop installers" again for ${tag} with the dry run off.`;
  }
  if (f.releaseWorkflow) {
    return `Start the "Release CodeHarden" workflow for ${tag} with the dry run off: it adds what is missing.`;
  }
  return at.group === "npm" || at.group === "package"
    ? `Publish ${tag} to npm: scripts/harden/publish.sh on a clean checkout of the tag.`
    : `Start the "Desktop installers" workflow for ${tag} with the dry run off: it builds the installers and publishes the GitHub release.`;
}
