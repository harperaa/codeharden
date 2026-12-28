import { errorMessage } from "../../services/errors";
import {
  type KeepCtx,
  type MergeWatch,
  openUpdateWatches,
  stepWatch,
  watchesAfterMerge,
  watchKey,
} from "./keep-mergeable";

/**
 * The service's watches after merges (phase 4b, `keep-mergeable.ts`): which verified pull
 * requests are read again, one look at a time each. Kept in memory; after a restart the updates
 * still open are watched again, and the newest merge each mode project has is read once more.
 */
export class MergeKeeper {
  private readonly watches = new Map<string, MergeWatch>();
  private readonly stepping = new Set<string>();
  /** Mode projects whose open updates and newest merge were read since the start. */
  private readonly started = new Set<string>();

  constructor(private readonly ctx: () => KeepCtx) {}

  /** A merge (`pr.merged`): watch every pull request verified on its head. */
  async afterMerge(projectId: string, mergedNumber: number): Promise<void> {
    this.watches.delete(watchKey(projectId, mergedNumber));
    try {
      for (const w of await watchesAfterMerge(this.ctx(), projectId, mergedNumber)) this.add(w);
    } catch (error) {
      this.ctx().ports.log(`verification: after #${mergedNumber} merged: ${errorMessage(error)}`);
    }
  }

  /**
   * One look at each watch. A pull request already watched keeps its watch (and the merge it
   * counts updates for) when another merge comes, so one update is in flight at a time.
   */
  async tick(): Promise<void> {
    const ctx = this.ctx();
    if (ctx.db.status().state !== "ok") return;
    const gh = ctx.ports.github;
    for (const project of ctx.ports.projects()) {
      if (this.started.has(project.id) || !ctx.modeActive(project.id)) continue;
      if (!gh.isGithubProject(project.id)) continue;
      this.started.add(project.id);
      for (const w of openUpdateWatches(ctx, project.id)) this.add(w);
      const newest = gh
        .merges(project.id)
        .reduce<{ number: number; mergedAt: string } | null>(
          (best, m) => (!best || m.mergedAt > best.mergedAt ? m : best),
          null,
        );
      if (newest) await this.afterMerge(project.id, newest.number);
    }
    for (const [key, w] of [...this.watches]) {
      if (this.stepping.has(key)) continue;
      this.stepping.add(key);
      try {
        if ((await stepWatch(ctx, w)) === "drop") this.watches.delete(key);
      } catch (error) {
        ctx.ports.log(`verification: #${w.number}: keep mergeable: ${errorMessage(error)}`);
      } finally {
        this.stepping.delete(key);
      }
    }
  }

  /** A new record: nothing of the old one is watched, and every project is read again. */
  clear(): void {
    this.watches.clear();
    this.started.clear();
  }

  private add(w: MergeWatch): void {
    const key = watchKey(w.projectId, w.number);
    if (!this.watches.has(key)) this.watches.set(key, w);
  }
}
