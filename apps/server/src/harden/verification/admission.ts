import type { Project } from "@codeden/contracts";
import { type ActiveRun, addRequester, newActive } from "./active-run";
import { CI_LIST_REFILL_MS, deriveCiChecks, sameCiChecks } from "./ci-list";
import type { RunDriver } from "./driver";
import { runAreas } from "./learning-rules";
import type { PrRead, VerificationPorts } from "./ports";
import type { PrRun, VerificationRecordDb } from "./record-db";
import type { Recorder } from "./recorder";
import { reviewerForClass } from "./review-class";
import { changeClass, pushDocsOnly } from "./rules";
import type { RunEnd } from "./run-end";
import type { VerificationSettingsStore } from "./settings";
import { RUNNING_TEXT } from "./status-outbox";

/** How many times the mode tries a head again after its run ended `error`. */
export const ERROR_RETRIES = 2;

export type AdmitOptions = Pick<PrRun, "trigger" | "requestedBy" | "previousRunId"> &
  Pick<ActiveRun, "outside" | "owner"> & {
    /** The PM session that asked (`verify_pull_request`); undefined for the mode. */
    requester?: string | null;
    /**
     * An alert run only: whether at least one alert it was asked for still qualifies (open, its
     * tool still confirmed), asked again under this turn just before the run is recorded.
     */
    stillDue?: () => boolean;
    /**
     * Started again on the same head (`restart-review.ts`): a review handed over because no
     * provider could take it, or a run stopped on a size the PM allowed since. Only while
     * `previousRunId` is still the latest run.
     */
    restart?: true;
  };

export type AdmitResult =
  | { kind: "started" | "joined"; run: PrRun }
  /** `closed`: the pull request closed or merged meanwhile, so no run will ever start for it. */
  | { kind: "not_started"; why: string; closed?: true };

const CLOSED: AdmitResult = {
  kind: "not_started",
  why: "the pull request closed or merged",
  closed: true,
};
const isClosed = (state: string) => state === "closed" || state === "merged";

/**
 * The one place a run starts (`docs/codeharden-verification-design.md` §3.1, "One run per
 * head"). Admission is serialized per pull request, across every lookup it awaits: a request and
 * the mode on the same head can't both start a run. Under that turn it looks again: an active
 * run on the same head is joined (a requester is added once), one on another head is
 * superseded, the mode is asked again before an automatic run, and the head GitHub's details
 * describe must still be the head that was read. While a new record is being started nothing is
 * admitted.
 */
export class Admission {
  private readonly turns = new Map<string, Promise<unknown>>();
  /** When code last filled each project's CI check list (ms), in this process. */
  private readonly ciFilledAt = new Map<string, number>();
  private resetting = false;

  constructor(
    private readonly c: {
      ports: VerificationPorts;
      db: VerificationRecordDb;
      settings: VerificationSettingsStore;
      recorder: Recorder;
      end: RunEnd;
      driver: () => RunDriver;
      active: Map<string, ActiveRun>;
      modeActive: (projectId: string) => boolean;
    },
  ) {}

  /** Run `work` after every earlier admission of this pull request has finished. */
  serial<T>(projectId: string, number: number, work: () => Promise<T>): Promise<T> {
    const key = `${projectId}:${number}`;
    const before = this.turns.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.turns.set(key, mine);
    void mine
      .catch(() => undefined)
      .then(() => {
        if (this.turns.get(key) === mine) this.turns.delete(key);
      });
    return mine;
  }

  /** Hold every new admission and wait for those in flight (a new record is being started). */
  async drain(): Promise<void> {
    this.resetting = true;
    await Promise.allSettled([...this.turns.values()]);
  }

  release(): void {
    this.resetting = false;
  }

  admit(project: Project, read: PrRead, o: AdmitOptions): Promise<AdmitResult> {
    return this.serial(project.id, read.number, () => this.admitNow(project, read, o));
  }

  /**
   * Whether the push that brought `head` changed documentation only, from the compare with the
   * previous run's head on this pull request. Started beside the reads admission waits for and
   * never waited on itself: `get()` is the answer if it is in by then, else null (as for a first
   * head or a failed read), so a slow compare never holds a run.
   */
  private pushDocs(projectId: string, number: number, head: string): { get(): boolean | null } {
    let answer: boolean | null = null;
    const before = this.c.db
      .runs({ projectId, prNumber: number })
      .filter((r) => r.headSha !== head)
      .at(-1)?.headSha;
    const paths = this.c.ports.github.pushPaths;
    if (before && paths) {
      void paths(projectId, before, head)
        .then((files) => {
          answer = pushDocsOnly(files);
        })
        .catch(() => undefined);
    }
    return { get: () => answer };
  }

  private activeOn(projectId: string, number: number): ActiveRun[] {
    return [...this.c.active.values()].filter(
      (a) => a.run.projectId === projectId && a.run.prNumber === number,
    );
  }

  private async admitNow(project: Project, read: PrRead, o: AdmitOptions): Promise<AdmitResult> {
    const { ports, end, recorder } = this.c;
    const automatic = o.requestedBy.kind === "mode";
    const head = read.headSha as string;
    const stillMode = () => !automatic || this.c.modeActive(project.id);
    if (this.resetting) return { kind: "not_started", why: "a new record is being started" };
    // An alert run (and a handed-over review started again) follows the run it was asked after,
    // only while that is still the latest: a pass that waited long may find another run already
    // started, or even ended.
    const follows = o.trigger === "alert" || o.restart === true;
    const stillAfter = () =>
      !follows ||
      this.c.db.runs({ projectId: project.id, prNumber: read.number }).at(-1)?.id ===
        o.previousRunId;
    if (!stillAfter()) return { kind: "not_started", why: "another run followed that run" };
    const same = this.activeOn(project.id, read.number).find((a) => a.run.headSha === head);
    if (same) {
      if (o.requester !== undefined) addRequester(same, o.requester);
      return { kind: "joined", run: same.run };
    }
    // Those two are the only automatic runs on a head that had one already (§3.1, "Fix rounds").
    if (automatic && !follows && !this.headOpen(project.id, read.number, head)) {
      return { kind: "not_started", why: "this head was verified already" };
    }
    if (!stillMode()) return { kind: "not_started", why: "verification mode is off" };
    const pushDocs = this.pushDocs(project.id, read.number, head);
    await this.fillCiChecks(project.id);
    const pr = await ports.github.details(project.id, read.number);
    // Looked at again after the awaits: a person may have switched the mode off meanwhile, a
    // new record may be starting, and details of a newer head mustn't be recorded for this one.
    if (!stillMode()) return { kind: "not_started", why: "verification mode is off" };
    if (this.resetting) return { kind: "not_started", why: "a new record is being started" };
    // Closed or merged while it was read: no run starts on it, an alert run included.
    if (isClosed(pr.ref.state)) return CLOSED;
    if (pr.headSha !== head) {
      return { kind: "not_started", why: "a new head was pushed while it was being read" };
    }
    if (!stillAfter()) return { kind: "not_started", why: "another run followed that run" };
    const settings = this.c.settings.project(project.id);
    const choice = ports.sessions.reviewer(project.id, {
      provider: o.owner?.provider ?? null,
      model: o.owner?.model ?? null,
    });
    // One active run per pull request: a run on another head is superseded first.
    for (const old of this.activeOn(project.id, read.number)) {
      await end.finish(old, "superseded", "a new head was pushed", []);
    }
    // Stopping the old reviewer is awaited: the mode (or a new record) may have changed meanwhile.
    if (!stillMode()) return { kind: "not_started", why: "verification mode is off" };
    if (this.resetting) return { kind: "not_started", why: "a new record is being started" };
    // The alerts it was asked for may have been confirmed addressed, closed or unconfirmed while
    // GitHub answered: a run nothing calls for doesn't supersede a pass.
    if (o.stillDue && !o.stillDue()) {
      return { kind: "not_started", why: "no alert it was asked for still calls for a run" };
    }
    // The final guard: an alert run supersedes a passed run, so the pull request is read once more
    // after every wait above. Closed or merged meanwhile, nothing starts; a new head, not now.
    if (o.trigger === "alert") {
      const now = await ports.github.read(project.id, read.number);
      if (isClosed(now.state)) return CLOSED;
      if (now.headSha !== head) {
        return { kind: "not_started", why: "a new head was pushed while it was being read" };
      }
      if (this.resetting) return { kind: "not_started", why: "a new record is being started" };
      if (!stillMode()) return { kind: "not_started", why: "verification mode is off" };
      if (!stillAfter() || (o.stillDue && !o.stillDue())) {
        return { kind: "not_started", why: "no alert it was asked for still calls for a run" };
      }
    }
    const cls = changeClass(pr, pr.addedFiles, {
      protectedGlobs: project.factoryLimits.protectedPaths,
      smallChangeLines: settings.smallChangeLines,
    });
    const run = recorder.startRun({
      projectId: project.id,
      origin: "verification",
      pushDocsOnly: pushDocs.get(),
      prNumber: read.number,
      headSha: head,
      changeKey: null,
      diffKey: pr.diffKey ?? null,
      trigger: o.trigger,
      cause: null,
      requestedBy: o.requestedBy,
      prSession: { sessionId: o.owner?.id ?? null, startedBy: o.owner?.startedBy.kind ?? null },
      full: true,
      previousRunId: o.previousRunId,
      changeClass: cls,
      // Where the change is, for measuring lessons in their area (phase 5).
      areas: runAreas(pr.files),
      // Recorded at once, so a restart before the reviewer starts still knows it.
      outside: o.outside,
      // The picked reviewer, with the person's model and effort for this class (phase 4b; never
      // for a sensitive change); picked again while none is available.
      reviewerUsed: "wait" in choice ? null : reviewerForClass(choice, settings.reviewByClass, cls),
    });
    const a = newActive(run, project, settings, {
      outside: o.outside,
      owner: o.owner,
      requesters: o.requester !== undefined ? [o.requester] : [],
      baseBranch: read.baseBranch,
      nowMs: ports.now().getTime(),
    });
    a.pr = pr;
    this.c.active.set(run.id, a);
    // Without CI names, whether the project has CI at all shows on the head (`RunDriver`).
    if (settings.ciChecks?.names.length) {
      await end.status.post(run, "pending", RUNNING_TEXT);
    } else end.status.noCi(run);
    void this.c.driver().step(a);
    return { kind: "started", run };
  }

  /**
   * Whether the mode may start a run on this head: none yet, or every run on it ended `error`
   * and fewer than `ERROR_RETRIES` retries were made.
   */
  headOpen(projectId: string, number: number, head: string): boolean {
    const onHead = this.c.db
      .runs({ projectId, prNumber: number })
      .filter((r) => r.headSha === head);
    return onHead.every((r) => r.state === "error") && onHead.length <= ERROR_RETRIES;
  }

  /**
   * Fill the CI check names (§3.2, `ci-list.ts`): from the default branch's required checks, else
   * from the checks every recently merged pull request reported. Tried on every admission while
   * there is no list; a list code filled is filled again at most once an hour per project; a
   * person's list is never touched. The settings are read again after GitHub answers, so a switch
   * a person flipped meanwhile is kept, and a list changed meanwhile is left as it is.
   */
  private async fillCiChecks(projectId: string): Promise<void> {
    const before = this.c.settings.project(projectId).ciChecks;
    if (before?.source === "person") return;
    const nowMs = this.c.ports.now().getTime();
    if (
      before !== null &&
      nowMs - (this.ciFilledAt.get(projectId) ?? -Infinity) < CI_LIST_REFILL_MS
    ) {
      return;
    }
    this.ciFilledAt.set(projectId, nowMs);
    const { github } = this.c.ports;
    const required = github.requiredChecks?.bind(github);
    const next = await deriveCiChecks(before, {
      required: required && (() => required(projectId)),
      merged: () => github.mergedHeads(projectId, 5),
    });
    if (!next) return;
    const now = this.c.settings.project(projectId);
    if (!sameCiChecks(now.ciChecks, before)) return;
    this.c.settings.setProject(projectId, { ...now, ciChecks: next }, this.c.ports.now());
  }
}
