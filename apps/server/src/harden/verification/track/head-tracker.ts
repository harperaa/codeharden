import { isDeepStrictEqual } from "node:util";
import type { GithubPr, VerificationHeadChecks } from "@codeden/contracts";
import { isSyncPr } from "../../dashboard/facts";
import { testShape } from "../../dashboard/sensitive";
import { syncRuleStatus } from "../../dashboard/services-deps";
import { expectedJobs } from "../ci-filters";
import type { VerificationPorts } from "../ports";
import type { VerificationRecordDb } from "../record-db";
import { headChecksOf, isSettled } from "./checks";
import type { TrackPort } from "./ports";

/**
 * The checks of pull requests' heads, kept in step with GitHub
 * (`docs/codeharden-verification-page.md`, "Kept in sync"). The app's own GitHub sync says when
 * something about a pull request changed; only then is the head read in full. A settled reading is
 * recorded, once per change; one still going is kept in memory and read again after a restart.
 */

/** How long after a head is first seen its expected checks may still make their first report. */
const YOUNG_MS = 5 * 60_000;
/** How often a head that hasn't settled is read again when the sync says nothing new. */
const UNSETTLED_MS = 5 * 60_000;
/** Heads read per pass at most: the rest wait for the next pass, a minute later. */
const READS_PER_PASS = 8;
/** Ended syncs read back on a first start, newest first. */
const SYNC_BACKFILL = 10;
/** How fresh a head's reading must be when a person opens it. */
export const OPEN_FRESH_MS = 60_000;

interface Live {
  checks: VerificationHeadChecks;
  /** What the sync said when it was read. */
  print: string;
  at: number;
}

export interface TrackCtx {
  ports: VerificationPorts;
  track: TrackPort;
  db: VerificationRecordDb;
  /** The project's CI check names (`ciChecks`). */
  listed(projectId: string): readonly string[];
  /** False once a new record was started after the pass began: nothing of it is written then. */
  live(): boolean;
}

/** Same reading but for when it was read. */
export function sameReading(a: VerificationHeadChecks, b: VerificationHeadChecks): boolean {
  return isDeepStrictEqual({ ...a, readAt: "" }, { ...b, readAt: "" });
}

/** Record a settled reading, unless it is what is recorded already. */
export function recordHead(ctx: TrackCtx, checks: VerificationHeadChecks): void {
  if (!checks.settled || !ctx.live()) return;
  const before = ctx.db.headChecks(checks.projectId, checks.headSha);
  if (before && sameReading(before, checks)) return;
  ctx.db.append({
    projectId: checks.projectId,
    at: checks.readAt,
    kind: "head_checks.recorded",
    payload: checks,
  });
}

/** What the app's sync knows of a pull request that can change its checks. */
const printOf = (pr: GithubPr) =>
  JSON.stringify([pr.headSha, pr.state, pr.baseBranch, pr.updatedAt, pr.checks.checks]);

export class HeadTracker {
  private readonly heads = new Map<string, Live>();
  /** When each head was first seen by this process. */
  private readonly seen = new Map<string, number>();

  clear(): void {
    this.heads.clear();
  }

  /** The newest reading of a head: this process's, else the recorded one. */
  of(ctx: Pick<TrackCtx, "db">, projectId: string, sha: string): VerificationHeadChecks | null {
    return this.heads.get(`${projectId}:${sha}`)?.checks ?? ctx.db.headChecks(projectId, sha);
  }

  /** One pass over a project's open pull requests, and the syncs that ended without a reading. */
  async tick(ctx: TrackCtx, projectId: string): Promise<void> {
    let reads = 0;
    const now = ctx.ports.now().getTime();
    const open = ctx.track.prs(projectId, "open");
    const ended = ctx.track
      .prs(projectId, "closed")
      .filter((pr) => isSyncPr(pr))
      .slice(0, SYNC_BACKFILL)
      .filter((pr) => pr.headSha && !this.of(ctx, projectId, pr.headSha)?.settled);
    for (const pr of [...open, ...ended]) {
      if (!pr.headSha) continue;
      const live = this.heads.get(`${projectId}:${pr.headSha}`);
      const print = printOf(pr);
      if (live?.print === print) {
        // What is still pending an hour after a pull request ended isn't waited for.
        const over = pr.closedAt !== null && now - Date.parse(pr.closedAt) > 60 * 60_000;
        if (live.checks.settled || over || now - live.at < UNSETTLED_MS) continue;
      }
      if (reads >= READS_PER_PASS) return;
      reads += 1;
      await this.read(ctx, pr);
      if (!ctx.live()) return;
    }
  }

  /** Read a pull request's head from GitHub now, and record it when it has settled. */
  async read(ctx: TrackCtx, pr: GithubPr): Promise<VerificationHeadChecks | null> {
    const sha = pr.headSha;
    if (!sha) return null;
    const { track, ports } = ctx;
    const print = printOf(pr);
    const now = ports.now();
    const key = `${pr.projectId}:${sha}`;
    const first = this.seen.get(key) ?? now.getTime();
    this.seen.set(key, first);
    const [head, files, labels, workflows] = await Promise.all([
      track.head(pr.projectId, sha),
      track.paths(pr.projectId, pr.number),
      track.labels(pr.projectId, pr.number),
      // Unreadable files: only what reported (and the confirmed names) is listed.
      track.workflowFiles(pr.projectId, sha).catch(() => null),
    ]);
    const quarantine = syncRuleStatus(
      head.statuses.map((s) => ({
        context: s.context,
        description: s.description,
        creator: s.creator === null ? null : { login: s.creator },
      })),
    ).text;
    const sync = isSyncPr(pr, labels, quarantine);
    const defaultBranch = ports.github.repo(pr.projectId).defaultBranch;
    const ended = pr.state === "merged" || pr.state === "closed";
    const list = headChecksOf(head, {
      event: "pull_request",
      expected:
        workflows &&
        expectedJobs(workflows, "pull_request", {
          paths: files.paths,
          complete: files.complete,
          baseBranch: pr.baseBranch,
          headBranch: pr.headBranch,
        }),
      listed: ctx.listed(pr.projectId),
      draft: pr.state === "draft",
      docsOnly: files.complete ? testShape(files.paths).docsOnly : null,
      defaultBranch,
      baseBranch: pr.baseBranch,
      sync,
      approved: labels.includes("sync-approved"),
      young: !ended && now.getTime() - first < YOUNG_MS,
    });
    const checks: VerificationHeadChecks = {
      projectId: pr.projectId,
      headSha: sha,
      prNumber: pr.number,
      readAt: now.toISOString(),
      settled: isSettled(list),
      checks: list.slice(0, 500),
      sync,
      labels: labels.map((l) => l.slice(0, 100)).slice(0, 100),
    };
    if (!ctx.live()) return checks;
    this.heads.set(key, { checks, print, at: now.getTime() });
    recordHead(ctx, checks);
    return checks;
  }
}
