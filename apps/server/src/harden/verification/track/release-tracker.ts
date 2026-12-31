import { isDeepStrictEqual } from "node:util";
import type {
  VerificationHeadChecks,
  VerificationNightly,
  VerificationRelease,
} from "@codeden/contracts";
import { errorMessage } from "../../../services/errors";
import { GithubRateLimitError } from "../../../services/github/client";
import { TOO_LONG } from "../ci-reader";
import { headChecksOf, isActive, isSettled, stateOf } from "./checks";
import { expectedOn } from "./expected";
import { recordHead, type TrackCtx } from "./head-tracker";
import type {
  TrackCommit,
  TrackGithubRelease,
  TrackJob,
  TrackNpm,
  TrackTag,
  TrackWorkflowRun,
} from "./ports";
import { buildRelease } from "./release";
import { NIGHTLY_WORKFLOW, RELEASE_TAG, RELEASE_WORKFLOW, RELEASE_WORKFLOWS } from "./release-jobs";
import { countingRun, rehearsalOf } from "./release-runs";
import { isReleaseWorkflow } from "./release-workflow";

/**
 * The project's releases and nightly runs, kept in step with GitHub and npm
 * (`docs/codeharden-verification-page.md`, "Kept in sync"). Each pass asks the lists (unchanged
 * ones cost no rate limit) and works out the latest releases again from them; a release or a run
 * is recorded only when its answer changed, so a first start fills in the past and a second one
 * adds nothing.
 */

/** Releases followed, newest first: what a first start fills in, and what stays current. */
export const RELEASES_FOLLOWED = 8;
/** Nightly runs followed, newest first. */
export const NIGHTLIES_FOLLOWED = 15;
/** Tags in one list of GitHub's at most (`TrackPort.tags` asks for one page). */
const TAGS_LISTED = 100;
/** How often the newest release's commit is read again once its checks have settled. */
const NEWEST_AGAIN_MS = 10 * 60_000;

/** What one pass reads once for all of a project's releases. */
interface Lists {
  packageName: string;
  published: TrackGithubRelease[];
  npm: TrackNpm;
  runs: TrackWorkflowRun[][];
}

export class ReleaseTracker {
  /** When each release commit's checks were read by this process, and what they were. */
  private readonly heads = new Map<string, { at: number; checks: VerificationHeadChecks }>();
  /** Jobs of an ended attempt never change. */
  private readonly endedJobs = new Map<string, TrackJob[]>();
  private readonly commits = new Map<string, TrackCommit>();
  /** Whether a release's commit has the release workflow; a commit's files never change. */
  private readonly withWorkflow = new Map<string, boolean>();
  /** When a pass last read every followed release of a project. */
  private readonly read = new Map<string, string>();

  clear(): void {
    this.heads.clear();
    this.read.clear();
  }

  /** When the project's releases were last read whole; null: not since the start. */
  readAt(projectId: string): string | null {
    return this.read.get(projectId) ?? null;
  }

  /** The newest reading of a release's commit in this process. */
  head(projectId: string, sha: string): VerificationHeadChecks | null {
    return this.heads.get(`${projectId}:${sha}`)?.checks ?? null;
  }

  async tick(ctx: TrackCtx, projectId: string): Promise<void> {
    const what = ctx.track.releaseOf(projectId);
    if (!what) return;
    const { track } = ctx;
    const listed = await track.tags(projectId);
    if (!ctx.live()) return;
    this.dropRemoved(ctx, projectId, listed);
    const tags = listed
      .filter((t) => RELEASE_TAG.test(t.name))
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, RELEASES_FOLLOWED);
    let whole = await this.attempt(ctx, "the nightly runs", () => this.nightlies(ctx, projectId));
    if (!ctx.live()) return;
    if (tags.length > 0) {
      const lists: Lists = {
        packageName: what.packageName,
        published: await track.releases(projectId),
        npm: await track.npm(what.packageName),
        runs: [],
      };
      for (const file of RELEASE_WORKFLOWS) lists.runs.push(await track.runsOf(projectId, file));
      for (const [i, tag] of tags.entries()) {
        // The rest wait for the next minute; what was read so far is kept.
        if (!ctx.room()) return;
        const read = await this.attempt(ctx, tag.name, () =>
          this.release(ctx, projectId, tag, i === 0, lists),
        );
        whole = whole && read;
        if (!ctx.live()) return;
      }
    }
    if (whole) this.read.set(projectId, ctx.ports.now().toISOString());
  }

  /** One part on its own: what can't be read keeps no other from being read, but a rate limit does. */
  private async attempt(ctx: TrackCtx, what: string, read: () => Promise<void>): Promise<boolean> {
    try {
      await read();
      return true;
    } catch (error) {
      if (error instanceof GithubRateLimitError) throw error;
      ctx.ports.log(`verification: following ${what}: ${errorMessage(error)}`);
      return false;
    }
  }

  private async release(
    ctx: TrackCtx,
    projectId: string,
    tag: TrackTag,
    newest: boolean,
    lists: Lists,
  ): Promise<void> {
    const commit = await this.commit(ctx, projectId, tag.sha);
    const checks = await this.checks(ctx, projectId, tag, newest);
    const counting = lists.runs.flatMap((list) => countingRun(list, tag.name) ?? []);
    const withJobs = [];
    for (const run of counting.sort((a, b) => b.id - a.id)) {
      withJobs.push({ run, jobs: await this.jobs(ctx, projectId, run) });
    }
    const before = ctx.db.releases(projectId).find((r) => r.tag === tag.name);
    const kept = before?.commit === tag.sha ? before : undefined;
    const release = buildRelease({
      projectId,
      packageName: lists.packageName,
      tag,
      commit,
      checks: checks.checks,
      nightly: this.nightlyOf(ctx, projectId, commit, kept),
      nightlyStep:
        kept?.state === "passed" ? (kept.steps.find((s) => s.id === "nightly") ?? null) : null,
      runs: withJobs,
      rehearsal: rehearsalOf(
        lists.runs.flat(),
        tag.name,
        ctx.ports.github.repo(projectId).defaultBranch,
      ),
      releaseWorkflow:
        counting.some(isReleaseWorkflow) || (await this.hasWorkflow(ctx, projectId, tag.sha)),
      npm: lists.npm,
      github: lists.published.find((r) => r.tag === tag.name) ?? null,
      now: ctx.ports.now(),
    });
    if (!ctx.live() || (before && isDeepStrictEqual(before, release))) return;
    ctx.db.append({
      projectId,
      at: ctx.ports.now().toISOString(),
      kind: "release.recorded",
      payload: release,
    });
  }

  /**
   * Releases whose tag GitHub no longer lists leave the page. A list as long as GitHub gives may
   * be cut short, and then says nothing about a tag older than the oldest one on it.
   */
  private dropRemoved(ctx: TrackCtx, projectId: string, listed: readonly TrackTag[]): void {
    const names = new Set(listed.map((t) => t.name));
    const oldest = listed.map((t) => t.name).sort()[0] ?? "";
    for (const { tag } of ctx.db.releases(projectId)) {
      if (names.has(tag) || (listed.length >= TAGS_LISTED && tag < oldest)) continue;
      ctx.db.append({
        projectId,
        at: ctx.ports.now().toISOString(),
        kind: "release.removed",
        payload: { projectId, tag },
      });
    }
  }

  /**
   * The nightly run that tested a release: once one is named, always that run (its newest
   * attempt), so a later night on the same commit changes nothing. Else the first one on the
   * release's own commit, else the last one on the released code.
   */
  private nightlyOf(
    ctx: TrackCtx,
    projectId: string,
    commit: TrackCommit,
    before: VerificationRelease | undefined,
  ): VerificationNightly | null {
    // Newest run and attempt first, those just read included.
    const known = ctx.db.nightlies(projectId);
    const named = before?.steps.find((s) => s.id === "nightly")?.url;
    const first = known.findLast((n) => n.headSha === commit.sha)?.runId;
    return (
      (named ? known.find((n) => n.url === named) : undefined) ??
      known.find((n) => n.runId === first) ??
      known.find((n) => n.headSha === commit.parent) ??
      null
    );
  }

  private async commit(ctx: TrackCtx, projectId: string, sha: string): Promise<TrackCommit> {
    const known = this.commits.get(sha) ?? (await ctx.track.commit(projectId, sha));
    this.commits.set(sha, known);
    return known;
  }

  /** Whether the repository has the release workflow at this commit; asked again if unanswered. */
  private async hasWorkflow(ctx: TrackCtx, projectId: string, sha: string): Promise<boolean> {
    const known = this.withWorkflow.get(sha);
    if (known !== undefined) return known;
    try {
      const files = await ctx.track.workflowFiles(projectId, sha);
      const has = files.some((f) => f.path.endsWith(`/${RELEASE_WORKFLOW}`));
      this.withWorkflow.set(sha, has);
      return has;
    } catch (error) {
      if (error instanceof GithubRateLimitError) throw error;
      return false;
    }
  }

  private async jobs(ctx: TrackCtx, projectId: string, run: TrackWorkflowRun) {
    const key = `${run.id}:${run.attempt}`;
    const known = this.endedJobs.get(key);
    if (known) return known;
    const jobs = await ctx.track.jobs(projectId, run);
    if (!isActive(stateOf(run)) && !jobs.some((j) => isActive(stateOf(j)))) {
      this.endedJobs.set(key, jobs);
    }
    return jobs;
  }

  /** The checks on the release's commit: once per start, and again while it is the newest. */
  private async checks(ctx: TrackCtx, projectId: string, tag: TrackTag, newest: boolean) {
    const key = `${projectId}:${tag.sha}`;
    const now = ctx.ports.now();
    const known = this.heads.get(key);
    const age = known ? now.getTime() - known.at : Number.POSITIVE_INFINITY;
    const done = known && isSettled(known.checks.checks);
    if (known && (done ? !newest || age < NEWEST_AGAIN_MS : age < 60_000)) {
      return known.checks;
    }
    const commit = await this.commit(ctx, projectId, tag.sha);
    const branch = ctx.ports.github.repo(projectId).defaultBranch;
    const head = await ctx.track.head(projectId, tag.sha);
    const at = { projectId, sha: tag.sha, ref: tag.sha, head };
    const expected = await expectedOn(ctx, at, "push", {
      paths: [],
      complete: false,
      baseBranch: branch,
      headBranch: branch,
    });
    const list = headChecksOf(head, {
      event: "push",
      expected,
      baseOnly: false,
      listed: [],
      draft: false,
      docsOnly: null,
      defaultBranch: branch,
      baseBranch: null,
      sync: false,
      approved: false,
      young: now.getTime() - Date.parse(commit.at) < 5 * 60_000,
      conflicting: false,
    });
    const checks: VerificationHeadChecks = {
      projectId,
      headSha: tag.sha,
      prNumber: null,
      readAt: now.toISOString(),
      settled: isSettled(list) && expected !== TOO_LONG,
      checks: list.slice(0, 500),
      sync: false,
      labels: [],
      seen: null,
    };
    if (ctx.live()) {
      this.heads.set(key, { at: now.getTime(), checks });
      recordHead(ctx, checks);
    }
    return checks;
  }

  /** The latest nightly runs, newest first; each attempt recorded once, and again if it changes. */
  private async nightlies(ctx: TrackCtx, projectId: string): Promise<void> {
    const runs = (await ctx.track.runsOf(projectId, NIGHTLY_WORKFLOW))
      .sort((a, b) => b.id - a.id)
      .slice(0, NIGHTLIES_FOLLOWED);
    const known = new Map(ctx.db.nightlies(projectId).map((n) => [`${n.runId}:${n.attempt}`, n]));
    for (const run of runs) {
      const before = known.get(`${run.id}:${run.attempt}`);
      // An attempt that ended is a fact: it is never read or recorded a second time.
      if (before && !isActive(before.state) && before.state === stateOf(run)) continue;
      if (!ctx.room()) return;
      const jobs = await this.jobs(ctx, projectId, run);
      const nightly: VerificationNightly = {
        projectId,
        runId: run.id,
        attempt: run.attempt,
        headSha: run.headSha,
        event: run.event,
        startedBy: run.event === "schedule" ? null : run.actor,
        state: stateOf(run),
        startedAt: run.createdAt,
        finishedAt: isActive(stateOf(run)) ? null : run.updatedAt,
        url: run.url,
        jobs: jobs.slice(0, 100).map((j) => ({
          name: j.name.slice(0, 300),
          group: run.name.slice(0, 300),
          state: stateOf(j),
          why: null,
          url: j.url,
          startedAt: j.startedAt,
          finishedAt: j.finishedAt,
          attempt: j.attempt,
        })),
      };
      if (!ctx.live()) return;
      if (before && isDeepStrictEqual(before, nightly)) continue;
      ctx.db.append({
        projectId,
        at: ctx.ports.now().toISOString(),
        kind: "nightly.recorded",
        payload: nightly,
      });
    }
  }
}
