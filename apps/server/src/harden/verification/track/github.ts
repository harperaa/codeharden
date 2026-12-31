import { HARDEN_PACKAGE_NAME, HARDEN_REPOSITORY } from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { DEFAULT_REGISTRY, registryPackagePath } from "../../../services/updates/registry";
import { ciAnswersOf } from "../../ci-answers";
import type { WorkflowFile } from "../ci-filters";
import { WORKFLOW_LIMITS } from "../ci-patterns";
import { KeptFiles } from "./kept-files";
import type {
  TrackGithubRelease,
  TrackJob,
  TrackNpm,
  TrackPort,
  TrackStatus,
  TrackWorkflowRun,
} from "./ports";

/**
 * The real `TrackPort`, over the app's GitHub client and the public npm registry. Reads only.
 * Lists are asked with their ETag and kept: an unchanged one answers 304, which costs no rate
 * limit (`docs/codeharden-verification-page.md`, "Kept in sync").
 */

const WORKFLOWS_DIR = ".github/workflows";
const MAX_WORKFLOW_FILES = 50;
/** Files GitHub lists for a pull request at most. */
const MAX_FILES = 3_000;
/** A workflow file that isn't there is looked for again after this. */
const NO_WORKFLOW_MS = 60 * 60_000;
/** The registry is asked at most this often. */
const NPM_MS = 60_000;

const iso = (t: string | null | undefined): string | null => (t ? new Date(t).toISOString() : null);

interface RawRun {
  id: number;
  name?: string | null;
  display_title?: string;
  path: string;
  event: string;
  head_sha: string;
  head_branch: string | null;
  status: string | null;
  conclusion: string | null;
  run_attempt?: number;
  check_suite_id?: number;
  actor?: { login: string } | null;
  triggering_actor?: { login: string } | null;
  html_url: string;
  created_at: string;
  updated_at: string;
}

const runOf = (w: RawRun): TrackWorkflowRun => ({
  id: w.id,
  name: w.name || w.path,
  title: w.display_title ?? w.name ?? "",
  path: w.path,
  event: w.event,
  headSha: w.head_sha,
  headBranch: w.head_branch,
  status: w.status ?? "",
  conclusion: w.conclusion,
  attempt: w.run_attempt ?? 1,
  suiteId: w.check_suite_id ?? null,
  actor: w.triggering_actor?.login ?? w.actor?.login ?? null,
  url: w.html_url,
  createdAt: new Date(w.created_at).toISOString(),
  updatedAt: new Date(w.updated_at).toISOString(),
});

export function githubTrackPort(s: AppServices, doFetch: typeof fetch = fetch): TrackPort {
  const at = (projectId: string) => {
    const { owner, repo } = s.github.githubRepo(projectId);
    return { owner, repo };
  };
  let asked = 0;
  const run = <T>(fn: Parameters<typeof s.github.client.run<T>>[0]) => {
    asked += 1;
    return s.github.client.run(fn);
  };

  const lists = new Map<string, { etag: string; data: unknown }>();
  const conditional = async <T>(route: string, params: Record<string, unknown>): Promise<T> => {
    asked += 1;
    const key = JSON.stringify([route, params]);
    const known = lists.get(key);
    const res = await s.github.client.conditionalGet<T>(route, params, known?.etag);
    if (res.status === 304) return known?.data as T;
    if (res.etag) lists.set(key, { etag: res.etag, data: res.data });
    return res.data;
  };

  const kept = new KeptFiles();
  const noWorkflow = new Map<string, number>();
  let npm: { name: string; at: number; data: TrackNpm } | null = null;

  return {
    asked: () => asked,
    prs: (projectId, state) => s.github.data.prs(projectId, state, state === "open" ? 500 : 200),
    pr: (projectId, number) => s.github.data.pr(projectId, number) ?? null,
    ciPassed: (pr) => ciAnswersOf(s).of(pr),
    labels: async (projectId, number) =>
      (
        await conditional<Array<{ name: string }>>(
          "GET /repos/{owner}/{repo}/issues/{issue_number}/labels",
          { ...at(projectId), issue_number: number, per_page: 100 },
        )
      ).map((l) => l.name),
    paths: async (projectId, number) => {
      const pr = s.github.data.pr(projectId, number);
      const change = { projectId, number, ref: pr?.headSha ?? "", base: pr?.baseBranch ?? "" };
      const known = kept.paths(change);
      if (known) return known;
      const files = await run((o) =>
        o.paginate(o.rest.pulls.listFiles, {
          ...at(projectId),
          pull_number: number,
          per_page: 100,
        }),
      );
      const answer = {
        paths: files.flatMap((f) =>
          f.previous_filename ? [f.filename, f.previous_filename] : [f.filename],
        ),
        complete: files.length < MAX_FILES,
      };
      kept.setPaths(change, answer);
      return answer;
    },
    head: async (projectId, sha) => {
      const repo = at(projectId);
      const [runs, statuses, workflows] = await Promise.all([
        run((o) => o.paginate(o.rest.checks.listForRef, { ...repo, ref: sha, per_page: 100 })),
        run((o) =>
          o.paginate(o.rest.repos.listCommitStatusesForRef, { ...repo, ref: sha, per_page: 100 }),
        ),
        run((o) =>
          o.paginate(o.rest.actions.listWorkflowRunsForRepo, {
            ...repo,
            head_sha: sha,
            per_page: 100,
          }),
        ),
      ]);
      return {
        runs: runs.map((r) => ({
          id: r.id,
          name: r.name,
          status: r.status,
          conclusion: r.conclusion ?? null,
          app: r.app?.slug ?? null,
          suiteId: r.check_suite?.id ?? null,
          url: r.html_url ?? r.details_url ?? null,
          startedAt: iso(r.started_at),
          finishedAt: iso(r.completed_at),
        })),
        statuses: statuses.map(
          (t): TrackStatus => ({
            context: t.context,
            state: t.state,
            description: t.description ?? null,
            creator: t.creator?.login ?? null,
            url: t.target_url ?? null,
            at: new Date(t.created_at).toISOString(),
          }),
        ),
        workflows: workflows.map((w) => runOf(w as RawRun)),
      };
    },
    keepOnly: (projectId, refs) => kept.keepOnly(projectId, refs),
    workflowFiles: async (projectId, ref) => {
      const repo = at(projectId);
      const listing = await run((o) =>
        o.rest.repos.getContent({ ...repo, path: WORKFLOWS_DIR, ref }),
      ).then(
        (r) => r.data,
        (error: unknown) => {
          // No such folder on this commit: no workflows.
          if ((error as { status?: unknown }).status === 404) return [];
          throw error;
        },
      );
      if (!Array.isArray(listing)) return [{ path: WORKFLOWS_DIR, text: null }];
      const files = listing.filter((f) => /\.ya?ml$/.test(f.name));
      if (files.length > MAX_WORKFLOW_FILES) return [{ path: WORKFLOWS_DIR, text: null }];
      // Too much together: none is read, so none is fetched.
      const over = files.reduce((n, f) => n + f.size, 0) > WORKFLOW_LIMITS.totalChars;
      const out: WorkflowFile[] = [];
      const texts = new Map<string, string>();
      for (const f of files) {
        if (over || f.type !== "file" || f.size > WORKFLOW_LIMITS.fileChars) {
          out.push({ path: f.path, text: null });
          continue;
        }
        let text = kept.text(f.sha);
        if (text === undefined) {
          const { data } = await run((o) => o.rest.git.getBlob({ ...repo, file_sha: f.sha }));
          text = Buffer.from(data.content, "base64").toString("utf8");
        }
        texts.set(f.sha, text);
        out.push({ path: f.path, text });
      }
      kept.setTexts({ projectId, ref }, texts);
      return out;
    },
    tags: async (projectId) =>
      (
        await conditional<Array<{ name: string; commit: { sha: string } }>>(
          "GET /repos/{owner}/{repo}/tags",
          { ...at(projectId), per_page: 100 },
        )
      ).map((t) => ({ name: t.name, sha: t.commit.sha })),
    runsOf: async (projectId, workflowFile) => {
      const key = `${projectId}:${workflowFile}`;
      if (Date.now() - (noWorkflow.get(key) ?? Number.NEGATIVE_INFINITY) < NO_WORKFLOW_MS) {
        return [];
      }
      try {
        const data = await conditional<{ workflow_runs: RawRun[] }>(
          "GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs",
          { ...at(projectId), workflow_id: workflowFile, per_page: 50 },
        );
        return data.workflow_runs.map(runOf);
      } catch (error) {
        if ((error as { status?: unknown }).status !== 404) throw error;
        noWorkflow.set(key, Date.now());
        return [];
      }
    },
    releases: async (projectId) =>
      (
        await conditional<
          Array<{
            tag_name: string;
            draft: boolean;
            published_at: string | null;
            html_url: string;
            assets: Array<{ name: string; state: string }>;
          }>
        >("GET /repos/{owner}/{repo}/releases", { ...at(projectId), per_page: 30 })
      ).map(
        (r): TrackGithubRelease => ({
          tag: r.tag_name,
          draft: r.draft,
          publishedAt: iso(r.published_at),
          url: r.html_url,
          files: r.assets.filter((a) => a.state === "uploaded").map((a) => a.name),
        }),
      ),
    jobs: async (projectId, workflowRun) => {
      const jobs = await run((o) =>
        o.paginate(o.rest.actions.listJobsForWorkflowRun, {
          ...at(projectId),
          run_id: workflowRun.id,
          filter: "latest",
          per_page: 100,
        }),
      );
      return jobs.map(
        (j): TrackJob => ({
          name: j.name,
          status: j.status,
          conclusion: j.conclusion,
          attempt: j.run_attempt ?? workflowRun.attempt,
          url: j.html_url,
          startedAt: iso(j.started_at),
          finishedAt: iso(j.completed_at),
          steps: (j.steps ?? []).map((t) => ({
            name: t.name,
            status: t.status,
            conclusion: t.conclusion,
            startedAt: iso(t.started_at),
            finishedAt: iso(t.completed_at),
          })),
        }),
      );
    },
    commit: async (projectId, sha) => {
      const { data } = await run((o) =>
        o.rest.repos.getCommit({ ...at(projectId), ref: sha, per_page: 1 }),
      );
      const date = data.commit.committer?.date ?? data.commit.author?.date;
      if (!date) throw new Error(`GitHub gave no date for commit ${sha.slice(0, 7)}`);
      return {
        sha,
        parent: data.parents[0]?.sha ?? null,
        login: data.author?.login ?? null,
        at: new Date(date).toISOString(),
      };
    },
    // Only the package's name goes out, as with the app's own update check.
    npm: async (name) => {
      if (npm?.name === name && Date.now() - npm.at < NPM_MS) return npm.data;
      asked += 1;
      const res = await doFetch(`${DEFAULT_REGISTRY}/${registryPackagePath(name)}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok && res.status !== 404) throw new Error(`the npm registry answered ${res.status}`);
      const body = res.ok
        ? ((await res.json()) as {
            "dist-tags"?: Record<string, string>;
            time?: Record<string, string>;
            versions?: Record<string, unknown>;
          })
        : {};
      const versions = Object.fromEntries(
        Object.keys(body.versions ?? {}).flatMap((v) => {
          const t = iso(body.time?.[v]);
          return t ? [[v, t]] : [];
        }),
      );
      const data = { latest: body["dist-tags"]?.latest ?? null, versions };
      npm = { name, at: Date.now(), data };
      return data;
    },
    releaseOf: (projectId) => {
      const { owner, repo } = at(projectId);
      return `${owner}/${repo}`.toLowerCase() === HARDEN_REPOSITORY.toLowerCase()
        ? { packageName: HARDEN_PACKAGE_NAME }
        : null;
    },
  };
}
