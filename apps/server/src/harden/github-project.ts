import type { GithubService } from "../services/github/github-service";

/**
 * Whether a project has a GitHub repository. Upstream's factory port asked this as
 * `isGithubProject` until upstream 0.16, whose `canRun` is also true for a project whose work is
 * kept on this computer. CodeHarden's verification and Dashboard read GitHub itself, so they keep
 * asking the narrower question.
 */
export function hasGithubRepository(
  github: Pick<GithubService, "githubRepo">,
  projectId: string,
): boolean {
  try {
    github.githubRepo(projectId);
    return true;
  } catch {
    return false;
  }
}
