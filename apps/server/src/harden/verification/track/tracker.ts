import type {
  GithubPr,
  VerificationHeadChecks,
  VerificationNightly,
  VerificationPrChecks,
  VerificationPrHead,
  VerificationReleaseView,
  VerificationSyncView,
} from "@codeden/contracts";
import { errorMessage } from "../../../services/errors";
import { GithubRateLimitError } from "../../../services/github/client";
import { isSyncPr } from "../../dashboard/facts";
import type { VerificationPorts } from "../ports";
import type { VerificationRecordDb } from "../record-db";
import { HeadTracker, OPEN_FRESH_MS, type TrackCtx } from "./head-tracker";
import type { TrackPort } from "./ports";
import { NIGHTLIES_FOLLOWED, RELEASES_FOLLOWED, ReleaseTracker } from "./release-tracker";
import { nightlyRows, prHeads, releaseViews, syncViews } from "./view";

/**
 * Follows GitHub for the Verification page: every check of each pull request's head, the
 * releases, the nightly runs and the syncs (`docs/codeharden-verification-page.md`). It reads
 * and records; it never starts, merges, re-runs or publishes anything. Only projects whose
 * verification is on are followed; what was recorded before stays on the page.
 */

/**
 * How often GitHub and npm may be asked in one minute, all projects together (one head's reading
 * already begun is finished). GitHub allows 5,000 requests an hour for everything the app does.
 */
export const ASKS_PER_MINUTE = 60;

export interface TrackedProject {
  releases: VerificationReleaseView[];
  releasesReadAt: string | null;
  nightlies: VerificationNightly[];
  syncs: VerificationSyncView[];
  prs: VerificationPrHead[];
}

export const emptyTracked = (): TrackedProject => ({
  releases: [],
  releasesReadAt: null,
  nightlies: [],
  syncs: [],
  prs: [],
});

export interface TrackerDeps {
  ports: VerificationPorts;
  track: TrackPort;
  db: VerificationRecordDb;
  modeActive(projectId: string): boolean;
  listed(projectId: string): readonly string[];
}

export class Tracker {
  private readonly heads = new HeadTracker();
  private readonly releases = new ReleaseTracker();
  private ticking: Promise<void> | null = null;
  /** Until when GitHub said not to ask (ms). */
  private pausedUntil = 0;
  /** Bumped by a new record: a pass begun before it writes nothing. */
  private epoch = 0;
  /** The minute under way: when it began, and what the port had asked by then. */
  private minute = { at: Number.NEGATIVE_INFINITY, asked: 0 };
  /** The project a pass begins with: the one the last pass had no room left for. */
  private first: string | null = null;
  /** Whether this pass reads the releases before the pull requests. */
  private turn = true;

  constructor(private readonly deps: TrackerDeps) {}

  /** Whether this minute has room for another read. */
  private room(): boolean {
    const now = this.deps.ports.now().getTime();
    const asked = this.deps.track.asked();
    if (now - this.minute.at >= 60_000) this.minute = { at: now, asked };
    return asked - this.minute.asked < ASKS_PER_MINUTE;
  }

  /** A new record was started: everything is read and recorded again. */
  clear(): void {
    this.epoch += 1;
    this.heads.clear();
    this.releases.clear();
  }

  private ctx(): TrackCtx {
    const epoch = this.epoch;
    const { ports, track, db, listed } = this.deps;
    return {
      ports,
      track,
      db,
      listed,
      live: () => this.epoch === epoch,
      room: () => this.room(),
    };
  }

  /** One pass over the followed projects; a pass still going is joined, never doubled. */
  tick(): Promise<void> {
    this.ticking ??= this.pass().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async pass(): Promise<void> {
    const { ports, db, modeActive } = this.deps;
    if (db.status().state !== "ok" || ports.now().getTime() < this.pausedUntil) return;
    const followed = ports
      .projects()
      .filter((p) => modeActive(p.id) && ports.github.isGithubProject(p.id));
    const start = Math.max(
      0,
      followed.findIndex((p) => p.id === this.first),
    );
    this.first = null;
    this.turn = !this.turn;
    for (const project of [...followed.slice(start), ...followed.slice(0, start)]) {
      if (!this.room()) {
        this.first = project.id;
        return;
      }
      const ctx = this.ctx();
      // Each on its own: npm being away doesn't keep the pull requests from being read. They take
      // turns at going first, so neither uses up every minute.
      const parts = [
        ["pull requests", () => this.heads.tick(ctx, project.id)],
        ["releases", () => this.releases.tick(ctx, project.id)],
      ] as const;
      for (const [what, run] of this.turn ? parts.toReversed() : parts) {
        try {
          await run();
        } catch (error) {
          if (error instanceof GithubRateLimitError) {
            this.pausedUntil = error.resetAt;
            return;
          }
          ports.log(`verification: following ${what}: ${errorMessage(error)}`);
        }
        if (!ctx.live()) return;
      }
      // After the reads: a new head takes over the files it shares with the one it replaced.
      this.forget(project.id);
    }
  }

  /** What was kept for pull requests that closed and heads that were replaced isn't needed. */
  private forget(projectId: string): void {
    const { track, db } = this.deps;
    const open = track.prs(projectId, "open");
    const releases = db.releases(projectId).map((r) => r.commit);
    const refs = [...open.flatMap((pr) => [pr.headSha, pr.baseBranch]), ...releases];
    track.keepOnly(projectId, new Set(refs.filter((ref) => ref !== null)));
  }

  private checksOf(projectId: string, sha: string): VerificationHeadChecks | null {
    return this.releases.head(projectId, sha) ?? this.heads.of(this.deps, projectId, sha);
  }

  /** What the page shows for a project; `from`: the window's start, for syncs that ended. */
  view(projectId: string, from: string): TrackedProject {
    const { db, track } = this.deps;
    const read = new Map<string, VerificationHeadChecks | null>();
    const checksOf = (sha: string) => {
      const known = read.get(sha);
      if (known !== undefined) return known;
      const checks = this.checksOf(projectId, sha);
      read.set(sha, checks);
      return checks;
    };
    const open = track.prs(projectId, "open");
    const ended = track.prs(projectId, "closed");
    // The labels and the rule's status count too, once its head was read.
    const isSync = (pr: GithubPr) =>
      isSyncPr(pr) || (pr.headSha ? (checksOf(pr.headSha)?.sync ?? false) : false);
    return {
      releases: releaseViews(db.releases(projectId), checksOf, RELEASES_FOLLOWED),
      releasesReadAt: this.releases.readAt(projectId),
      nightlies: db.nightlies(projectId).slice(0, NIGHTLIES_FOLLOWED),
      syncs: syncViews(open, ended, isSync, checksOf, from, track.ciPassed),
      prs: prHeads(open, ended, isSync, checksOf, from, track.ciPassed),
    };
  }

  /** The releases and syncs running now, for the sidebar's badge. */
  running(projectId: string): { releases: number; syncs: number } {
    const { releases, syncs } = this.view(projectId, this.deps.ports.now().toISOString());
    return {
      releases: releases.filter((r) => r.state === "running").length,
      syncs: syncs.filter((s) => s.state === "running").length,
    };
  }

  /** Every check on a pull request's head, read again when the last reading isn't fresh. */
  async prChecks(projectId: string, prNumber: number): Promise<VerificationPrChecks> {
    const { track, db, ports } = this.deps;
    const pr = track.pr(projectId, prNumber);
    if (!pr?.headSha) {
      return {
        projectId,
        prNumber,
        checks: null,
        problem: "GitHub hasn't been synced for it yet.",
      };
    }
    const usable = db.status().state === "ok";
    let checks = usable ? this.heads.of(this.deps, projectId, pr.headSha) : null;
    let problem: string | null = null;
    const age = checks ? ports.now().getTime() - Date.parse(checks.readAt) : null;
    const ended = pr.state === "merged" || pr.state === "closed";
    if (age === null || (age > OPEN_FRESH_MS && !(ended && checks?.settled))) {
      try {
        const ctx = this.ctx();
        checks = await this.heads.read(usable ? ctx : { ...ctx, live: () => false }, pr);
      } catch (error) {
        problem = errorMessage(error);
      }
    }
    if (!checks || !usable) return { projectId, prNumber, checks, problem };
    const last = db.nightlies(projectId).find((n) => n.finishedAt !== null) ?? null;
    const branch = ports.github.repo(projectId).defaultBranch;
    return {
      projectId,
      prNumber,
      checks: { ...checks, checks: [...checks.checks, ...nightlyRows(last, branch)].slice(0, 500) },
      problem,
    };
  }
}
