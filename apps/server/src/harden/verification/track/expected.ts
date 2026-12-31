import { GithubRateLimitError } from "../../../services/github/client";
import type { ExpectedJobs, FilterInput } from "../ci-filters";
import type { TOO_LONG } from "../ci-reader";
import type { VerificationPorts } from "../ports";
import type { TrackHead, TrackPort } from "./ports";

/**
 * The jobs a commit's workflows start there, or null when their files weren't given this time: the
 * reading isn't settled then, whatever the reason, and is made again. `TOO_LONG` isn't settled
 * either, and stays the answer for these files. The files are those at `ref`: the commit itself,
 * or its base branch for a pull request from outside. The commit's own answer of "no workflows"
 * isn't believed while one of them has run on it.
 */
export async function expectedOn(
  c: { track: TrackPort; ports: Pick<VerificationPorts, "workflows" | "log"> },
  at: { projectId: string; sha: string; ref: string; head: TrackHead },
  event: "pull_request" | "push",
  change: Omit<FilterInput, "names" | "refs">,
): Promise<ExpectedJobs | typeof TOO_LONG | null> {
  try {
    const files = await c.track.workflowFiles(at.projectId, at.ref);
    const ran = at.head.workflows.some(
      (w) => w.event === event && w.path.startsWith(".github/workflows/"),
    );
    if (files.length === 0 && ran && at.ref === at.sha) return null;
    return await c.ports.workflows.expected(files, event, change);
  } catch (error) {
    if (error instanceof GithubRateLimitError) throw error;
    return null;
  }
}
