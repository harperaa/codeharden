import {
  type FactoryLimits,
  type FactoryLoop,
  type Project,
  ROOT_VISION_FILE,
  stillRunningInboxId,
} from "@codeden/contracts";
import { badRequest, conflict } from "../errors";
import { type FactoryContext, raiseInbox } from "./context";
import { hasBudget } from "./policy";
import { specPending } from "./spec-approval";
import { readVision } from "./vision";

/** Switching modes and the kill switch (§10.1). */

/**
 * The software and dark factory need a git repository, a vision file and limits with a daily
 * budget (sent with the switch, or saved while already in a factory mode). GitHub is recommended,
 * never required: without it the work is kept on this computer (`services/local-work`).
 */
export function assertCanEnter(
  ctx: FactoryContext,
  project: Project,
  opts: { limitsSent: boolean; wasFactory: boolean; limits: FactoryLimits },
): void {
  if (!ctx.github.canRun(project.id)) {
    throw conflict(
      "The software and dark factory need git: make the project's folder a git repository first",
      "not_a_repo",
    );
  }
  const blocked = opts.wasFactory ? null : ctx.github.blockedBy?.(project.id);
  if (blocked) {
    const why = `${blocked.charAt(0).toUpperCase()}${blocked.slice(1)}`;
    throw conflict(`${why}. Update Git, or connect the project to GitHub.`, "git_too_old");
  }
  if (!readVision(project).exists) {
    throw conflict(
      `Write the project vision (${project.visionPath}, or ${ROOT_VISION_FILE} at the project root) first`,
      "vision_required",
    );
  }
  if (!opts.limitsSent && !opts.wasFactory) {
    throw badRequest("Set the factory limits when switching to this mode", "limits_required");
  }
  if (!hasBudget(opts.limits)) {
    throw badRequest("The limits need a daily budget (usd or tokens)", "budget_required");
  }
}

/**
 * Stop now: stop every factory session of the project and put work that hadn't opened a PR back
 * in the queue. A spec waiting for a person's approval (`spec-approval.ts`) keeps waiting where it
 * is, with its inbox item: its builder is stopped, and their decision resumes it. The loop record
 * is the caller's to save (`stoppedLoop`). Returns the stopped ids.
 *
 * What has yet to stop is written down first (`FactoryLoop.stillRunning`), and each session leaves
 * that list once its agent is gone, so neither a restart nor an agent that doesn't stop makes
 * "stopped" untrue, and the screens see how far it is. Whether one is gone is only for the runner to
 * say: a session's status tells nothing about its agent. Work whose agent may still run stays with
 * it: no second one ever starts on it. `again`: only those left from before, by force.
 */
export async function stopWork(
  ctx: FactoryContext,
  projectId: string,
  opts: { again?: boolean } = {},
): Promise<string[]> {
  const before = ctx.store.loopOrNew(projectId, ctx.now()).stillRunning;
  const sessions = opts.again
    ? before
    : [...new Set([...before, ...ctx.sessions.unended(projectId)])];
  if (!opts.again) ctx.store.noteSwitch(projectId, { stillRunning: sessions });
  const { stopped, left } = await ctx.sessions.stopAll(sessions, {
    byForce: opts.again,
    onGone: (id) => ctx.store.noteGone(projectId, id),
  });
  tellStillRunning(ctx, projectId, left, opts.again === true);
  const isIn = (ids: string[], id: string | null) => id !== null && ids.includes(id);
  for (const item of ctx.store.items(projectId, ["building", "verifying"])) {
    const agents = [item.builderSessionId, item.reviewerSessionId];
    if (agents.some((id) => isIn(left, id))) continue;
    // Tried again: the rest was put back the first time.
    if (opts.again && !agents.some((id) => isIn(stopped, id))) continue;
    if (item.stage === "building" && specPending(item)) continue;
    ctx.store.updateItem(item.id, (i) =>
      i.stage === "building" && !i.pr
        ? { ...i, stage: "backlog", builderSessionId: null, note: "Stopped by the kill switch" }
        : {
            ...i,
            reviewerSessionId: i.review ? i.reviewerSessionId : null,
            note: "Stopped by the kill switch",
          },
    );
  }
  return stopped;
}

/** One inbox item while agents run that shouldn't, which goes once they are gone. `again`: a person who dismissed it isn't told by every try. */
function tellStillRunning(
  ctx: FactoryContext,
  projectId: string,
  left: string[],
  again: boolean,
): void {
  const id = stillRunningInboxId(projectId);
  const told = ctx.inbox.find(id);
  if (left.length === 0) {
    if (told?.status === "open") ctx.inbox.close(told, "resolved", { note: "stopped" });
    return;
  }
  if (again && told?.status !== "open") return;
  const { name } = ctx.projects.get(projectId);
  const agents = left.length === 1 ? "One agent" : `${left.length} agents`;
  raiseInbox(ctx, {
    id,
    kind: "run_failed",
    notify: "failure",
    priority: "high",
    projectId,
    sessionId: left[0] ?? null,
    title: `${agents} didn't stop`,
    body: `${name}: everything else has stopped. CodeDen keeps trying, and no other agent starts on the same work. If it goes on, end the agent's process on the computer it runs on.`,
  });
}

/**
 * A stopped loop: the scout's round closed and any drain over. The reason of a pause it was in is
 * kept (one left from an earlier pause isn't), because stopping settles none of it.
 */
export function stoppedLoop(loop: FactoryLoop): FactoryLoop {
  const wasPaused = loop.state === "paused" || loop.state === "stopped";
  return {
    ...loop,
    state: "stopped",
    pausedReason: wasPaused ? loop.pausedReason : null,
    drain: null,
    scout: { ...loop.scout, round: null },
  };
}

/** A stopped loop that may go on: paused again if it was, until that is resumed or lifts. */
export function releasedLoop(loop: FactoryLoop): FactoryLoop {
  const state = loop.pausedReason && loop.state !== "draining" ? "paused" : "idle";
  return { ...loop, state, drain: null, drainedAt: null };
}

/**
 * The kill switch's Stop now: stop every factory session of the project, put work that hadn't
 * opened a PR back in the queue, close the scout's round, end a drain and stop the loop. Returns
 * the stopped ids.
 */
export async function haltProject(
  ctx: FactoryContext,
  projectId: string,
  opts: { again?: boolean } = {},
): Promise<string[]> {
  const stopped = await stopWork(ctx, projectId, opts);
  ctx.store.saveLoop(stoppedLoop(ctx.store.loopOrNew(projectId, ctx.now())));
  return stopped;
}
