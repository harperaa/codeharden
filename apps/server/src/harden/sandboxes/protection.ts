import type { HardenRepoProtection, Project } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";

/**
 * What the app reads of a repository to tell whether its default branch is guarded (§9.5): the
 * repository's default branch, whether that branch is protected, the rules (rulesets) that
 * apply to it, and whether classic protection requires signed commits. `GET`s only, with the
 * person's GitHub sign-in on the server. Each answers null where GitHub won't say (a token that
 * may not read protection, a 404).
 */
export interface ProtectionApi {
  defaultBranch(owner: string, repo: string): Promise<string>;
  branchProtected(owner: string, repo: string, branch: string): Promise<boolean | null>;
  branchRules(owner: string, repo: string, branch: string): Promise<string[] | null>;
  classicSignatures(owner: string, repo: string, branch: string): Promise<boolean | null>;
  /**
   * The repository's active rulesets (final review, I-A): each one's target, whether it covers
   * every ref of that kind, and its rule types. Null when they can't be read.
   */
  rulesets?(owner: string, repo: string): Promise<RulesetSummary[] | null>;
}

/** One active ruleset, as the protection reader judges it. */
export interface RulesetSummary {
  target: string;
  /** Its include list names every branch or tag (`~ALL`, `refs/heads/*`, `refs/tags/*`). */
  coversAll: boolean;
  rules: string[];
}

/** Rules that keep a direct push off the branch: a pull request is required, or updates are. */
const GUARDING_RULES = new Set(["pull_request", "update"]);

/** Rules that keep a ref from being moved, forced or deleted by a push. */
const REF_RULES = new Set(["update", "non_fast_forward", "deletion", "creation", "pull_request"]);

/** Whether an active ruleset of `target` covers every ref of its kind with a guarding rule. */
export function refsGuarded(sets: RulesetSummary[] | null, target: "branch" | "tag") {
  if (sets === null) return null;
  return sets.some(
    (s) => s.target === target && s.coversAll && s.rules.some((r) => REF_RULES.has(r)),
  );
}

/**
 * Each project's default branch protection, read once per project and kept in memory until a
 * person asks again (`refresh`). A project that isn't on GitHub has none.
 */
export class RepoProtectionReader {
  private readonly cache = new Map<string, HardenRepoProtection>();
  private readonly reading = new Map<string, Promise<HardenRepoProtection | null>>();

  constructor(
    private readonly deps: {
      api: () => ProtectionApi | null;
      now: () => number;
      log?: (message: string) => void;
    },
  ) {}

  /** What was read for the project, without asking GitHub. */
  cached(projectId: string): HardenRepoProtection | undefined {
    return this.cache.get(projectId);
  }

  /** The default branch GitHub reported, once read. */
  githubDefault(projectId: string): string | null {
    return this.cache.get(projectId)?.defaultBranch ?? null;
  }

  /** The project's protection: read once, again only with `refresh`; null off GitHub. */
  async read(
    project: Project,
    opts: { refresh?: boolean } = {},
  ): Promise<HardenRepoProtection | null> {
    if (project.kind !== "github") return null;
    const known = this.cache.get(project.id);
    if (known && !opts.refresh) return known;
    const inFlight = this.reading.get(project.id);
    if (inFlight) return inFlight;
    const read = this.fetch(project).finally(() => this.reading.delete(project.id));
    this.reading.set(project.id, read);
    return read;
  }

  private async fetch(project: Project & { kind: "github" }): Promise<HardenRepoProtection> {
    const { owner, repo } = project.github;
    const base = {
      projectId: project.id,
      repo: `${owner}/${repo}`,
      checkedAt: new Date(this.deps.now()).toISOString(),
    };
    const api = this.deps.api();
    if (!api) {
      const none: HardenRepoProtection = {
        ...base,
        defaultBranch: null,
        protected: null,
        signaturesRequired: null,
        error: "GitHub isn't connected",
        otherRefs: null,
      };
      return none;
    }
    let result: HardenRepoProtection;
    try {
      const branch = await api.defaultBranch(owner, repo);
      const [classic, rules] = await Promise.all([
        api.branchProtected(owner, repo, branch),
        api.branchRules(owner, repo, branch),
      ]);
      const ruled = rules?.some((type) => GUARDING_RULES.has(type)) ?? false;
      const isProtected =
        classic === true || ruled ? true : classic === null && rules === null ? null : false;
      let signed: boolean | null = rules?.includes("required_signatures") ? true : null;
      if (signed === null && classic) signed = await api.classicSignatures(owner, repo, branch);
      if (signed === null && rules !== null && classic === false) signed = false;
      const sets = api.rulesets ? await api.rulesets(owner, repo).catch(() => null) : null;
      result = {
        ...base,
        defaultBranch: branch,
        protected: isProtected,
        signaturesRequired: signed,
        error: null,
        otherRefs: { branches: refsGuarded(sets, "branch"), tags: refsGuarded(sets, "tag") },
      };
    } catch (error) {
      result = {
        ...base,
        defaultBranch: null,
        protected: null,
        signaturesRequired: null,
        error: errorMessage(error).slice(0, 2000),
        otherRefs: null,
      };
    }
    this.cache.set(project.id, result);
    this.deps.log?.(
      `sandboxes: ${base.repo}: default branch ${result.protected === null ? "protection unknown" : result.protected ? "protected" : "not protected"}`,
    );
    return result;
  }
}

/** A status of 404 or 403 from GitHub: it won't say. */
function unreadable(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 404 || status === 403;
}

/** The API over Octokit (the server's `GithubClient.run`). */
export function octokitProtectionApi(
  run: <T>(fn: (octokit: OctokitLike) => Promise<T>) => Promise<T>,
): ProtectionApi {
  return {
    defaultBranch: (owner, repo) =>
      run(async (o) => (await o.rest.repos.get({ owner, repo })).data.default_branch),
    branchProtected: (owner, repo, branch) =>
      run(
        async (o) => (await o.rest.repos.getBranch({ owner, repo, branch })).data.protected,
      ).catch((error: unknown) => {
        if (unreadable(error)) return null;
        throw error;
      }),
    branchRules: (owner, repo, branch) =>
      run(async (o) =>
        (await o.rest.repos.getBranchRules({ owner, repo, branch, per_page: 100 })).data.map(
          (rule) => rule.type,
        ),
      ).catch((error: unknown) => {
        if (unreadable(error)) return null;
        throw error;
      }),
    classicSignatures: (owner, repo, branch) =>
      run(
        async (o) =>
          (await o.rest.repos.getCommitSignatureProtection({ owner, repo, branch })).data.enabled,
      ).catch(() => null),
    rulesets: (owner, repo) =>
      run(async (o) => {
        const listed = (
          await o.rest.repos.getRepoRulesets({ owner, repo, per_page: 100, includes_parents: true })
        ).data;
        const out: RulesetSummary[] = [];
        for (const set of listed.slice(0, 50)) {
          if (set.enforcement !== "active") continue;
          const full = (await o.rest.repos.getRepoRuleset({ owner, repo, ruleset_id: set.id }))
            .data;
          const include = full.conditions?.ref_name?.include ?? [];
          const all = full.target === "tag" ? "refs/tags/*" : "refs/heads/*";
          out.push({
            target: full.target ?? "branch",
            coversAll: include.some((p) => p === "~ALL" || p === all || p === `${all}*`),
            rules: (full.rules ?? []).map((r) => r.type),
          });
        }
        return out;
      }).catch((error: unknown) => {
        if (unreadable(error)) return null;
        throw error;
      }),
  };
}

/** The part of Octokit the reader uses. */
export interface OctokitLike {
  rest: {
    repos: {
      get(p: { owner: string; repo: string }): Promise<{ data: { default_branch: string } }>;
      getBranch(p: {
        owner: string;
        repo: string;
        branch: string;
      }): Promise<{ data: { protected: boolean } }>;
      getBranchRules(p: {
        owner: string;
        repo: string;
        branch: string;
        per_page?: number;
      }): Promise<{ data: { type: string }[] }>;
      getCommitSignatureProtection(p: {
        owner: string;
        repo: string;
        branch: string;
      }): Promise<{ data: { enabled: boolean } }>;
      getRepoRulesets(p: {
        owner: string;
        repo: string;
        per_page?: number;
        includes_parents?: boolean;
      }): Promise<{ data: { id: number; enforcement: string }[] }>;
      getRepoRuleset(p: { owner: string; repo: string; ruleset_id: number }): Promise<{
        data: {
          target?: string;
          conditions?: { ref_name?: { include?: string[] } } | null;
          rules?: { type: string }[];
        };
      }>;
    };
  };
}
