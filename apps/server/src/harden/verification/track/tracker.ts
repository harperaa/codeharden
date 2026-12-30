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

export interface TrackedProject {
  releases: VerificationReleaseView[];
  nightlies: VerificationNightly[];
  syncs: VerificationSyncView[];
  prs: VerificationPrHead[];
}

export const emptyTracked = (): TrackedProject => ({
  releases: [],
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

  constructor(private readonly deps: TrackerDeps) {}

  /** A new record was started: everything is read and recorded again. */
  clear(): void {
    this.epoch += 1;
    this.heads.clear();
    this.releases.clear();
  }

  private ctx(): TrackCtx {
    const epoch = this.epoch;
    const { ports, track, db, listed } = this.deps;
    return { ports, track, db, listed, live: () => this.epoch === epoch };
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
    for (const project of ports.projects()) {
      if (!modeActive(project.id) || !ports.github.isGithubProject(project.id)) continue;
      const ctx = this.ctx();
      // Each on its own: npm being away doesn't keep the pull requests from being read.
      for (const [what, run] of [
        ["pull requests", () => this.heads.tick(ctx, project.id)],
        ["releases", () => this.releases.tick(ctx, project.id)],
      ] as const) {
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
    }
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
      nightlies: db.nightlies(projectId).slice(0, NIGHTLIES_FOLLOWED),
      syncs: syncViews(open, ended, isSync, checksOf, from),
      prs: prHeads(open, ended, isSync, checksOf, from),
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
