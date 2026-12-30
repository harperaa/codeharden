import { isDeepStrictEqual } from "node:util";
import type {
  VerificationHeadChecks,
  VerificationNightly,
  VerificationRelease,
} from "@codeden/contracts";
import { expectedJobs } from "../ci-filters";
import { headChecksOf, isActive, isSettled, stateOf } from "./checks";
import { recordHead, type TrackCtx } from "./head-tracker";
import type { TrackCommit, TrackJob, TrackTag, TrackWorkflowRun } from "./ports";
import { buildRelease, countingRun } from "./release";
import { NIGHTLY_WORKFLOW, RELEASE_TAG, RELEASE_WORKFLOWS } from "./release-jobs";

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
/** How often the newest release's commit is read again once its checks have settled. */
const NEWEST_AGAIN_MS = 10 * 60_000;

export class ReleaseTracker {
  /** When each release commit's checks were read by this process, and what they were. */
  private readonly heads = new Map<string, { at: number; checks: VerificationHeadChecks }>();
  /** Jobs of an ended attempt never change. */
  private readonly endedJobs = new Map<string, TrackJob[]>();
  private readonly commits = new Map<string, TrackCommit>();

  clear(): void {
    this.heads.clear();
  }

  /** The newest reading of a release's commit in this process. */
  head(projectId: string, sha: string): VerificationHeadChecks | null {
    return this.heads.get(`${projectId}:${sha}`)?.checks ?? null;
  }

  async tick(ctx: TrackCtx, projectId: string): Promise<void> {
    const what = ctx.track.releaseOf(projectId);
    if (!what) return;
    const { track } = ctx;
    const nightlies = await this.nightlies(ctx, projectId);
    const tags = (await track.tags(projectId))
      .filter((t) => RELEASE_TAG.test(t.name))
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, RELEASES_FOLLOWED);
    if (tags.length === 0) return;
    const published = await track.releases(projectId);
    const npm = await track.npm(what.packageName);
    const runs: TrackWorkflowRun[][] = [];
    for (const file of RELEASE_WORKFLOWS) runs.push(await track.runsOf(projectId, file));
    for (const [i, tag] of tags.entries()) {
      const commit = await this.commit(ctx, projectId, tag.sha);
      const checks = await this.checks(ctx, projectId, tag, i === 0);
      const counting = runs.flatMap((list) => countingRun(list, tag.name) ?? []);
      const withJobs = [];
      for (const run of counting.sort((a, b) => b.id - a.id)) {
        withJobs.push({ run, jobs: await this.jobs(ctx, projectId, run) });
      }
      const nightly =
        nightlies.find((n) => n.headSha === commit.sha) ??
        nightlies.find((n) => n.headSha === commit.parent) ??
        this.recordedNightly(ctx, projectId, commit);
      const release = buildRelease({
        projectId,
        packageName: what.packageName,
        tag,
        commit,
        checks: checks.checks,
        nightly,
        runs: withJobs,
        npm,
        github: published.find((r) => r.tag === tag.name) ?? null,
        now: ctx.ports.now(),
      });
      if (!ctx.live()) return;
      this.record(ctx, release);
    }
  }

  private record(ctx: TrackCtx, release: VerificationRelease): void {
    const before = ctx.db.releases(release.projectId).find((r) => r.tag === release.tag);
    if (before && isDeepStrictEqual(before, release)) return;
    ctx.db.append({
      projectId: release.projectId,
      at: ctx.ports.now().toISOString(),
      kind: "release.recorded",
      payload: release,
    });
  }

  /** A nightly run older than those still listed, from the record. */
  private recordedNightly(
    ctx: TrackCtx,
    projectId: string,
    commit: TrackCommit,
  ): VerificationNightly | null {
    const known = ctx.db.nightlies(projectId);
    return (
      known.find((n) => n.headSha === commit.sha) ??
      known.find((n) => n.headSha === commit.parent) ??
      null
    );
  }

  private async commit(ctx: TrackCtx, projectId: string, sha: string): Promise<TrackCommit> {
    const known = this.commits.get(sha) ?? (await ctx.track.commit(projectId, sha));
    this.commits.set(sha, known);
    return known;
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
    if (known && (known.checks.settled ? !newest || age < NEWEST_AGAIN_MS : age < 60_000)) {
      return known.checks;
    }
    const commit = await this.commit(ctx, projectId, tag.sha);
    const branch = ctx.ports.github.repo(projectId).defaultBranch;
    const head = await ctx.track.head(projectId, tag.sha);
    const workflows = await ctx.track.workflowFiles(projectId, tag.sha).catch(() => null);
    const list = headChecksOf(head, {
      event: "push",
      expected:
        workflows &&
        expectedJobs(workflows, "push", {
          paths: [],
          complete: false,
          baseBranch: branch,
          headBranch: branch,
        }),
      listed: [],
      draft: false,
      docsOnly: null,
      defaultBranch: branch,
      baseBranch: null,
      sync: false,
      approved: false,
      young: now.getTime() - Date.parse(commit.at) < 5 * 60_000,
    });
    const checks: VerificationHeadChecks = {
      projectId,
      headSha: tag.sha,
      prNumber: null,
      readAt: now.toISOString(),
      settled: isSettled(list),
      checks: list.slice(0, 500),
      sync: false,
      labels: [],
    };
    if (ctx.live()) {
      this.heads.set(key, { at: now.getTime(), checks });
      recordHead(ctx, checks);
    }
    return checks;
  }

  /** The latest nightly runs, newest first; each attempt recorded once, and again if it changes. */
  private async nightlies(ctx: TrackCtx, projectId: string): Promise<VerificationNightly[]> {
    const runs = (await ctx.track.runsOf(projectId, NIGHTLY_WORKFLOW))
      .sort((a, b) => b.id - a.id)
      .slice(0, NIGHTLIES_FOLLOWED);
    const known = new Map(ctx.db.nightlies(projectId).map((n) => [`${n.runId}:${n.attempt}`, n]));
    const out: VerificationNightly[] = [];
    for (const run of runs) {
      const before = known.get(`${run.id}:${run.attempt}`);
      // An attempt that ended is a fact: it is never read or recorded a second time.
      if (before && !isActive(before.state) && before.state === stateOf(run)) {
        out.push(before);
        continue;
      }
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
      out.push(nightly);
      if (!ctx.live()) return out;
      if (before && isDeepStrictEqual(before, nightly)) continue;
      ctx.db.append({
        projectId,
        at: ctx.ports.now().toISOString(),
        kind: "nightly.recorded",
        payload: nightly,
      });
    }
    return out;
  }
}
