import type { GithubPr } from "@codeden/contracts";
import { ToolError } from "../../mcp/define";
import type { AppServices } from "../../services/container";
import { CiPassed } from "../ci-checks";
import { SYNC_QUARANTINE_CHECK } from "../dashboard/facts";
import { VERIFICATION_STATUS_CONTEXT } from "../verification/ci";
import { verificationOf } from "../verification/routes";
import { servicesPorts } from "../verification/services-ports";

/**
 * The CI gate of `merge_pull_request`. This check is the gate, not GitHub: a merge through the
 * API can pass a branch's protection when the signed-in account is an administrator, so nothing
 * here relies on GitHub refusing. It is the rule the wake on finished checks uses (`CiPassed`):
 * every check the project lists or its default branch requires has reported on this head and
 * passed. The statuses this app and the sync rule post say nothing about the code, so they never
 * count as CI.
 */
const NOT_CI = [VERIFICATION_STATUS_CONTEXT, SYNC_QUARANTINE_CHECK];

type Ci = Pick<CiPassed, "count">;
/** Kept per app: a project without a list needs the same result twice, a minute apart. */
const gates = new WeakMap<AppServices, Ci>();

/** Makes the gate over a scripted GitHub (tests). */
export function setMergeCi(s: AppServices, reads: ConstructorParameters<typeof CiPassed>[0]): void {
  gates.set(s, new CiPassed(reads, NOT_CI));
}

function gateOf(s: AppServices): Ci {
  let gate = gates.get(s);
  if (!gate) {
    const { github, now, log, workflows } = servicesPorts(s);
    const stored = (id: string) => verificationOf(s).settings.project(id).ciChecks;
    gate = new CiPassed({ github, now, log, stored, workflows }, NOT_CI);
    gates.set(s, gate);
  }
  return gate;
}

/** How many CI checks passed on the pull request's head; refuses when CI hasn't. */
export async function ciPassedForMerge(s: AppServices, pr: GithubPr): Promise<number> {
  const passed = await gateOf(s).count(pr);
  if (passed) return passed;
  throw new ToolError(
    `#${pr.number} isn't merged: its CI hasn't passed. Every check the project lists or its default branch requires must have reported on this head and passed. In a project that lists none, the finished checks must stay the same for a minute: call again then. Nothing was changed.`,
  );
}
