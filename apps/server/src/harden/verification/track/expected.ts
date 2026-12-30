import { GithubRateLimitError } from "../../../services/github/client";
import {
  type ExpectedJobs,
  expectedJobs,
  type FilterInput,
  type WorkflowFile,
} from "../ci-filters";
import type { TrackHead, TrackPort } from "./ports";

/**
 * The jobs a commit's own workflows start there, or null when GitHub didn't give their files this
 * time: the reading isn't settled then, whatever the reason, and is made again. An answer of "no
 * workflows" isn't believed while one of them has run on the commit.
 */
export async function expectedOn(
  track: TrackPort,
  at: { projectId: string; sha: string; head: TrackHead },
  event: "pull_request" | "push",
  change: Omit<FilterInput, "names" | "refs">,
): Promise<ExpectedJobs | null> {
  let files: WorkflowFile[];
  try {
    files = await track.workflowFiles(at.projectId, at.sha);
  } catch (error) {
    if (error instanceof GithubRateLimitError) throw error;
    return null;
  }
  const ran = at.head.workflows.some(
    (w) => w.event === event && w.path.startsWith(".github/workflows/"),
  );
  if (files.length === 0 && ran) return null;
  return expectedJobs(files, event, change);
}
