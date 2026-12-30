import type { LocalChange, LocalCheckRun, LocalComment, UserRequestRef } from "@codeden/contracts";
import { and, asc, eq, max } from "drizzle-orm";
import type { Db } from "../../db/client";
import {
  factoryRequests,
  githubIssues,
  githubPrs,
  localChanges,
  localCheckRuns,
  localComments,
} from "../../db/schema";

/** Reads of what local work keeps besides its issue and pull request rows (`GithubStore`). */
export class LocalWorkStore {
  constructor(private readonly db: Db) {}

  /** The next number of a work item or change: they share one numbering, as on GitHub. */
  nextNumber(projectId: string): number {
    const issue = this.db
      .select({ n: max(githubIssues.number) })
      .from(githubIssues)
      .where(eq(githubIssues.projectId, projectId))
      .get();
    const pr = this.db
      .select({ n: max(githubPrs.number) })
      .from(githubPrs)
      .where(eq(githubPrs.projectId, projectId))
      .get();
    return Math.max(issue?.n ?? 0, pr?.n ?? 0) + 1;
  }

  change(projectId: string, number: number): LocalChange | undefined {
    return this.db
      .select()
      .from(localChanges)
      .where(and(eq(localChanges.projectId, projectId), eq(localChanges.number, number)))
      .get()?.change;
  }

  /** The comments on an item or change, oldest first. */
  comments(projectId: string, number: number): LocalComment[] {
    return this.db
      .select()
      .from(localComments)
      .where(and(eq(localComments.projectId, projectId), eq(localComments.number, number)))
      .orderBy(asc(localComments.id))
      .all()
      .map((r) => r.comment);
  }

  nextCommentId(projectId: string): number {
    const last = this.db
      .select({ id: max(localComments.id) })
      .from(localComments)
      .where(eq(localComments.projectId, projectId))
      .get();
    return (last?.id ?? 0) + 1;
  }

  /** The person's message an issue was filed for, if it was. */
  askedFor(projectId: string, number: number): UserRequestRef | undefined {
    return this.db
      .select()
      .from(factoryRequests)
      .where(and(eq(factoryRequests.projectId, projectId), eq(factoryRequests.issueNumber, number)))
      .get()?.askedFor;
  }

  checkRun(projectId: string, tree: string): LocalCheckRun | undefined {
    return this.db
      .select()
      .from(localCheckRuns)
      .where(and(eq(localCheckRuns.projectId, projectId), eq(localCheckRuns.tree, tree)))
      .get()?.run;
  }
}
