import {
  VerificationLessonAction,
  VerificationProposalAction,
  VerificationProposalActionBody,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { badRequest, errorMessage, forbidden } from "../../services/errors";
import type { FactoryContext } from "../../services/factory/context";
import { forgetLesson } from "../../services/factory/lessons";
import { setVerificationLessonSource } from "./brief-lessons";
import { LearningService } from "./learning";
import { verificationOf } from "./routes";

/** How often the learning pass runs: promotion, measures, retirement, proposals. */
const LEARNING_PASS_MS = 10 * 60_000;

const services = new WeakMap<AppServices, LearningService>();
const running = new WeakMap<AppServices, { stop(): void }>();

/**
 * The merged pull request that resolved a filed proposal's issue, as the factory settles a closed
 * issue (`closed-issues.ts`): only an issue GitHub closed as completed (or without a reason) is
 * resolved by the merged pull request that names it. A "Fixes #n" merged into another branch
 * leaves the issue open, so it counts for nothing.
 */
export function resolvingPr(
  github: Pick<FactoryContext["github"], "issue" | "mergedPrClosing">,
  projectId: string,
  issue: number,
): number | null {
  const read = github.issue(projectId, issue);
  if (read?.state !== "closed") return null;
  if (read.stateReason && read.stateReason !== "completed") return null;
  return github.mergedPrClosing(projectId, issue)?.number ?? null;
}

/** The app's learning service, over the verification record (made on first use). */
export function learningOf(s: AppServices): LearningService {
  let service = services.get(s);
  if (!service) {
    const ctx = s.factory.ctx;
    const verification = verificationOf(s);
    service = new LearningService(verification.db, {
      now: () => ctx.now(),
      projectIds: () => s.projects.list().map((p) => p.id),
      learnFromReviews: (projectId) =>
        ctx.store.loopOrNew(projectId, ctx.now()).tuning.learnFromReviews,
      modeActive: (projectId) => verification.modeActive(projectId),
      confirmedTools: (projectId) =>
        verification.settings.project(projectId).outsideReviewers.names,
      factoryLessons: (projectId) => ctx.store.lessons(projectId),
      forgetFactoryLesson: (projectId, lessonId) => {
        forgetLesson(ctx, projectId, lessonId);
      },
      createIssue: async (projectId, issue) =>
        (await ctx.github.createIssue(projectId, { ...issue, labels: [] })).number,
      mergedPrClosing: (projectId, issue) => resolvingPr(ctx.github, projectId, issue),
      log: (message) => console.warn(`[codeharden] ${message}`),
    });
    services.set(s, service);
  }
  return service;
}

/**
 * Start the learning loop beside verification: lessons reach briefs and system prompts through
 * `brief-lessons.ts`, and a pass runs every ten minutes. Stopped with verification.
 */
export function startHardenLearning(s: AppServices): void {
  if (running.has(s)) return;
  setVerificationLessonSource({
    lessons: (projectId) => learningOf(s).briefLessonTexts(projectId),
    modeActive: (projectId) => verificationOf(s).modeActive(projectId),
  });
  const pass = () => {
    try {
      learningOf(s).pass();
    } catch (error) {
      console.warn(`[codeharden] verification: learning pass: ${errorMessage(error)}`);
    }
  };
  const first = setTimeout(pass, 15_000);
  const tick = setInterval(pass, LEARNING_PASS_MS);
  first.unref?.();
  tick.unref?.();
  running.set(s, {
    stop() {
      clearTimeout(first);
      clearInterval(tick);
      setVerificationLessonSource(null);
    },
  });
}

export function stopHardenLearning(s: AppServices): void {
  running.get(s)?.stop();
  running.delete(s);
}

/** A person's action changes what reaches prompts or files work: this computer only. */
function thisComputer(c: Parameters<typeof isRemoteRequest>[0], what: string): void {
  if (isRemoteRequest(c)) {
    throw forbidden(`${what} on the computer running the app.`, "this_computer_only");
  }
}

/**
 * The learning loop's routes under `/api/harden/dashboard/verification` (design §4, "Routes"):
 * the project's lessons and proposals, and a person's actions on them. No MCP tool reaches them.
 */
export function learningRoutes(s: AppServices) {
  return new Hono()
    .get("/projects/:id/learning", (c) => {
      const id = c.req.param("id");
      s.projects.get(id);
      return c.json(learningOf(s).view(id));
    })
    .post("/projects/:id/lessons/:lessonId/:action", (c) => {
      thisComputer(c, "Lessons are retired, restored and forgotten");
      const id = c.req.param("id");
      s.projects.get(id);
      const action = VerificationLessonAction.safeParse(c.req.param("action"));
      if (!action.success) throw badRequest("retire, restore or forget", "bad_action");
      return c.json(learningOf(s).lessonAction(id, c.req.param("lessonId"), action.data));
    })
    .post(
      "/projects/:id/proposals/:proposalId/:action",
      jsonBody(VerificationProposalActionBody),
      async (c) => {
        thisComputer(c, "Proposals are filed and dismissed");
        const id = c.req.param("id");
        s.projects.get(id);
        const action = VerificationProposalAction.safeParse(c.req.param("action"));
        if (!action.success) throw badRequest("file or dismiss", "bad_action");
        const body = c.req.valid("json");
        return c.json(
          await learningOf(s).proposalAction(
            id,
            c.req.param("proposalId"),
            action.data,
            body.reason,
          ),
        );
      },
    );
}
