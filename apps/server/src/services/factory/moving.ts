import type { Project } from "@codeden/contracts";
import { errorMessage } from "../errors";
import { type FactoryContext, raiseInbox } from "./context";

/** Inbox id of a move to GitHub that waits for the person. */
const moveInboxId = (projectId: string) => `inbox:factory-moving:${projectId}`;

/**
 * A factory whose local work moves to a GitHub repository found since (`local-work/move.ts`): the
 * items that finish here first, the only ones the tick goes on with; `moved` once the project is on
 * GitHub, where the next tick starts; undefined for every other project. What only the person can
 * do (sign in, push) is said once in the inbox.
 */
export async function advanceMove(
  ctx: FactoryContext,
  project: Project,
): Promise<ReadonlySet<string> | "moved" | undefined> {
  if (!ctx.move || project.kind !== "local") return undefined;
  const id = moveInboxId(project.id);
  const settle = (note: string) => {
    const asked = ctx.inbox.find(id);
    if (asked?.status === "open") ctx.inbox.close(asked, "resolved", { note });
  };
  if (!project.pendingGithub) {
    settle("the GitHub remote is gone again");
    return undefined;
  }
  const left = new Set(ctx.move.inProgress(project).map((i) => i.id));
  if (left.size > 0) return left;
  try {
    if (await ctx.move.finish(project)) {
      settle("moved to GitHub");
      return "moved";
    }
    const status = await ctx.move.status(project);
    if (status?.blockedBy && ctx.inbox.find(id)?.status !== "open") {
      raiseInbox(ctx, {
        id,
        kind: "message",
        notify: "needs_you",
        projectId: project.id,
        title: `${project.name} is ready to move to GitHub`,
        body: `One thing is left for you to do. ${status.blockedBy}. Then the factory goes on in ${status.repository}. Until then it starts nothing new.`,
      });
    }
  } catch (error) {
    // GitHub didn't answer: the next tick goes on where this one stopped.
    ctx.log?.(`factory: moving ${project.id} to GitHub: ${errorMessage(error)}`);
  }
  return left;
}
