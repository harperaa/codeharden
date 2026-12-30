import type { PatchedFile } from "../services/factory/diff-key";
import type { GithubService } from "../services/github/github-service";

/** The mode of an ordinary file: not named in the key, which stays what it is without modes. */
const ORDINARY = "100644";

/**
 * A pull request's changed files with their git mode at its head where it isn't an ordinary
 * file's: a link, an executable file, a submodule (docs/harden/UPSTREAM-DEVIATIONS.md, row 46).
 * GitHub's comparison doesn't send modes, so they come from the head's tree, in one read.
 *
 * `files` is null when they can't be told; `final` says whether asking again would change that.
 */
export async function hardenWithModes(
  github: GithubService,
  projectId: string,
  headSha: string,
  files: PatchedFile[],
): Promise<{ files: PatchedFile[] | null; final: boolean }> {
  const { owner, repo } = github.githubRepo(projectId);
  const read = await github.client
    .run((o) => o.rest.git.getTree({ owner, repo, tree_sha: headSha, recursive: "1" }))
    .then(
      ({ data }) => data,
      () => null,
    );
  if (!read) return { files: null, final: false };
  if (read.truncated) return { files: null, final: true };
  const modes = new Map(read.tree.map((entry) => [entry.path, entry.mode]));
  const out: PatchedFile[] = [];
  for (const file of files) {
    const mode = modes.get(file.path);
    // A removed file has none.
    if (!mode && file.status !== "removed") return { files: null, final: true };
    out.push(mode && mode !== ORDINARY ? { ...file, mode } : file);
  }
  return { files: out, final: true };
}
