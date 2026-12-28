import type { Octokit } from "@octokit/rest";
import type { RequiredCheck } from "./ci-list";

/**
 * The status checks a repository's default branch requires, read from GitHub with `GET`s only:
 * classic branch protection's required status checks, and the `required_status_checks` rules of
 * the rulesets that apply to the branch. Classic protection's "not protected" and "required status
 * checks not enabled" answers mean none; any other failure throws (the caller falls back).
 */
export async function readRequiredChecks(
  o: Octokit,
  repo: { owner: string; repo: string; defaultBranch: string },
): Promise<RequiredCheck[]> {
  const where = { owner: repo.owner, repo: repo.repo, branch: repo.defaultBranch };
  const classic = await o.rest.repos
    .getStatusChecksProtection(where)
    .then(({ data }): RequiredCheck[] =>
      data.checks?.length
        ? data.checks.map((c) => ({ context: c.context, appId: c.app_id ?? null }))
        : (data.contexts ?? []).map((context) => ({ context, appId: null })),
    )
    .catch((error: unknown) => {
      if (noneRequired(error)) return [];
      throw error;
    });
  const rules = await o.paginate(o.rest.repos.getBranchRules, { ...where, per_page: 100 });
  const fromRules = rules.flatMap((rule): RequiredCheck[] =>
    rule.type === "required_status_checks"
      ? (rule.parameters?.required_status_checks ?? []).map((c) => ({
          context: c.context,
          appId: c.integration_id ?? null,
        }))
      : [],
  );
  return [...classic, ...fromRules];
}

/** GitHub's 404 for a branch without protection, or protection without required checks. */
function noneRequired(error: unknown): boolean {
  const e = error as { status?: unknown; message?: unknown };
  return (
    e?.status === 404 &&
    typeof e.message === "string" &&
    /branch not protected|required status checks not enabled/i.test(e.message)
  );
}
