/** Every ref of a repository, as GitHub reports them now. */
export interface RefsApi {
  /** Full ref name (`refs/heads/…`, `refs/tags/…`, `refs/notes/…`) → the object id it points at. */
  refs(owner: string, repo: string): Promise<Map<string, string>>;
}

/** The part of Octokit `octokitRefsApi` uses. */
export interface OctokitRefsLike {
  paginate<T>(
    fn: unknown,
    params: { owner: string; repo: string; ref: string; per_page: number },
  ): Promise<T[]>;
  rest: { git: { listMatchingRefs: unknown } };
}

/**
 * `RefsApi` over Octokit (the server's `GithubClient.run`): `git/matching-refs` without a prefix,
 * which GitHub documents as every ref of the repository, notes and stashes included ("Anything in
 * the namespace is returned, not just heads and tags"), 100 a page.
 */
export function octokitRefsApi(
  run: <T>(fn: (octokit: OctokitRefsLike) => Promise<T>) => Promise<T>,
): RefsApi {
  return {
    refs: (owner, repo) =>
      run(async (o) => {
        const out = new Map<string, string>();
        const rows = await o.paginate<{ ref: string; object: { sha: string } }>(
          o.rest.git.listMatchingRefs,
          { owner, repo, ref: "", per_page: 100 },
        );
        for (const row of rows) {
          if (typeof row?.ref === "string" && row.ref.startsWith("refs/")) {
            out.set(row.ref, row.object.sha);
          }
        }
        return out;
      }),
  };
}
