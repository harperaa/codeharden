import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { GithubPr, VerificationHeadChecks } from "@codeden/contracts";
import { errorMessage } from "../../../services/errors";
import { GithubRateLimitError } from "../../../services/github/client";
import { hardenWithoutVerification } from "../../ci-checks";
import { isSyncPr } from "../../dashboard/facts";
import { testShape } from "../../dashboard/sensitive";
import { syncRuleStatus } from "../../dashboard/services-deps";
import { changesWorkflows } from "../ci-applicable";
import { TOO_LONG } from "../ci-reader";
import type { VerificationPorts } from "../ports";
import type { VerificationRecordDb } from "../record-db";
import { headChecksOf, isSettled } from "./checks";
import { expectedOn } from "./expected";
import type { TrackPort } from "./ports";

/**
 * The checks of pull requests' heads, kept in step with GitHub
 * (`docs/codeharden-verification-page.md`, "Kept in sync"). The app's own GitHub sync says when
 * something about a pull request changed; only then is the head read in full. A settled reading is
 * recorded, once per change, and isn't read again after a restart; one still going is kept in
 * memory and is.
 */

/** How long after a head is first seen its expected checks may still make their first report. */
const YOUNG_MS = 5 * 60_000;
/** How often a head that hasn't settled, or couldn't be read, is asked for again. */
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
  /** Whether asking again may bring more by itself. */
  more: boolean;
}

export interface TrackCtx {
  ports: VerificationPorts;
  track: TrackPort;
  db: VerificationRecordDb;
  /** The project's CI check names (`ciChecks`). */
  listed(projectId: string): readonly string[];
  /** False once a new record was started after the pass began: nothing of it is written then. */
  live(): boolean;
  /** Whether GitHub may be asked more in this minute, all projects together. */
  room(): boolean;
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

/** What the app's sync says of a pull request that decides its head's checks, hashed. */
function seenOf(pr: GithubPr): string {
  const { checks } = hardenWithoutVerification(pr).checks;
  const facts = [pr.headSha, pr.state, pr.baseBranch, pr.mergeable === "conflicting", checks];
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 32);
}

/** The same with its last change: a label moves only that. */
const printOf = (pr: GithubPr) => `${seenOf(pr)} ${pr.updatedAt}`;

/** Whether a recorded reading still stands: nothing that decides it changed since. */
function stands(recorded: VerificationHeadChecks | null, pr: GithubPr): boolean {
  if (!recorded?.settled || recorded.seen !== seenOf(pr)) return false;
  // A sync's labels are its reviews' verdict, and only its last change says that they moved.
  return !recorded.sync || Date.parse(recorded.readAt) >= Date.parse(pr.updatedAt);
}

export class HeadTracker {
  private readonly heads = new Map<string, Live>();
  /** When each head was first seen by this process. */
  private readonly seen = new Map<string, number>();
  /** When a head couldn't be read: it waits its turn again, and holds up nobody else. */
  private readonly failed = new Map<string, number>();
  /** The pull requests known to be the project's own (`VerificationGithub.isOwn`). */
  private readonly own = new Set<string>();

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
      if (!pr.headSha || !this.due(ctx, pr, now)) continue;
      if (reads >= READS_PER_PASS || !ctx.room()) return;
      reads += 1;
      const key = `${projectId}:${pr.headSha}`;
      try {
        await this.read(ctx, pr);
        this.failed.delete(key);
      } catch (error) {
        if (error instanceof GithubRateLimitError) throw error;
        this.failed.set(key, now);
        ctx.ports.log(`verification: following #${pr.number}: ${errorMessage(error)}`);
      }
      if (!ctx.live()) return;
    }
  }

  /** Whether a pull request's head is to be read in this pass. */
  private due(ctx: TrackCtx, pr: GithubPr, now: number): boolean {
    const key = `${pr.projectId}:${pr.headSha}`;
    const failedAt = this.failed.get(key);
    if (failedAt !== undefined && now - failedAt < UNSETTLED_MS) return false;
    const print = printOf(pr);
    let live = this.heads.get(key);
    if (!live) {
      const recorded = ctx.db.headChecks(pr.projectId, pr.headSha as string);
      if (recorded && stands(recorded, pr)) {
        live = { checks: recorded, print, at: Date.parse(recorded.readAt), more: false };
        this.heads.set(key, live);
      }
    }
    if (live?.print !== print) return true;
    // What is still pending an hour after a pull request ended isn't waited for.
    const over = pr.closedAt !== null && now - Date.parse(pr.closedAt) > 60 * 60_000;
    return live.more && !over && now - live.at >= UNSETTLED_MS;
  }

  /** Read a pull request's head from GitHub now, and record it when it has settled. */
  async read(ctx: TrackCtx, pr: GithubPr): Promise<VerificationHeadChecks | null> {
    const sha = pr.headSha;
    if (!sha) return null;
    const { track, ports } = ctx;
    const now = ports.now();
    const key = `${pr.projectId}:${sha}`;
    const first = this.seen.get(key) ?? now.getTime();
    this.seen.set(key, first);
    const [head, files, labels, own] = await Promise.all([
      track.head(pr.projectId, sha),
      track.paths(pr.projectId, pr.number),
      track.labels(pr.projectId, pr.number),
      this.isOwn(ctx, pr),
    ]);
    const expected = await expectedOn(
      ctx,
      { projectId: pr.projectId, sha, ref: own ? sha : pr.baseBranch, head },
      "pull_request",
      {
        paths: files.paths,
        complete: files.complete,
        baseBranch: pr.baseBranch,
        headBranch: pr.headBranch,
      },
    );
    const quarantine = syncRuleStatus(
      head.statuses.map((s) => ({
        context: s.context,
        description: s.description,
        creator: s.creator === null ? null : { login: s.creator },
      })),
    ).text;
    const sync = isSyncPr(pr, labels, quarantine);
    const ended = pr.state === "merged" || pr.state === "closed";
    const list = headChecksOf(head, {
      event: "pull_request",
      expected,
      baseOnly: !own && changesWorkflows(files),
      listed: ctx.listed(pr.projectId),
      draft: pr.state === "draft",
      docsOnly: files.complete ? testShape(files.paths).docsOnly : null,
      defaultBranch: ports.github.repo(pr.projectId).defaultBranch,
      baseBranch: pr.baseBranch,
      sync,
      approved: labels.includes("sync-approved"),
      young: !ended && now.getTime() - first < YOUNG_MS,
      conflicting: !ended && pr.mergeable === "conflicting",
    });
    const checks: VerificationHeadChecks = {
      projectId: pr.projectId,
      headSha: sha,
      prNumber: pr.number,
      readAt: now.toISOString(),
      settled: isSettled(list) && expected !== TOO_LONG,
      checks: list.slice(0, 500),
      sync,
      labels: labels.map((l) => l.slice(0, 100)).slice(0, 100),
      seen: seenOf(pr),
    };
    if (!ctx.live()) return checks;
    this.heads.set(key, {
      checks,
      print: printOf(pr),
      at: now.getTime(),
      more: !isSettled(list),
    });
    recordHead(ctx, checks);
    return checks;
  }

  /** Only a yes is kept: a no may be one that isn't known yet, so each reading asks again. */
  private async isOwn(ctx: TrackCtx, pr: GithubPr): Promise<boolean> {
    if (this.own.has(pr.id)) return true;
    const own = await ctx.ports.github.isOwn(pr.projectId, pr.number);
    if (own) this.own.add(pr.id);
    return own;
  }
}
