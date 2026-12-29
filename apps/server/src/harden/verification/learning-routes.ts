import {
  type GithubIssue,
  type GithubPr,
  githubPrId,
  VerificationLessonAction,
  VerificationProposalAction,
  VerificationProposalActionBody,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { badRequest, errorMessage, forbidden } from "../../services/errors";
import { forgetLesson } from "../../services/factory/lessons";
import { isTrustedAuthor, trustedLogins } from "../../services/factory/trust";
import { hasGithubRepository } from "../github-project";
import { setVerificationLessonSource } from "./brief-lessons";
import { LearningService } from "./learning";
import { SharedLearningService } from "./learning-shared";
import { verificationOf } from "./routes";
import { pmRecipient } from "./services-ports";

/** How often the learning pass runs: promotion, measures, retirement, proposals. */
const LEARNING_PASS_MS = 10 * 60_000;

const services = new WeakMap<AppServices, LearningService>();
const shared = new WeakMap<AppServices, SharedLearningService>();
const running = new WeakMap<AppServices, { stop(): void }>();

/**
 * How soon after a pull request's merge GitHub closes an issue the merge closed. GitHub does it
 * within seconds; both times are GitHub's own.
 */
export const CLOSED_BY_MERGE_MS = 2 * 60_000;

/** What `resolvingPr` reads of the synced GitHub data. */
export interface ClosureReader {
  issue(projectId: string, issue: number): GithubIssue | null;
  /** The project's closed and merged pull requests, as synced. */
  closedPrs(projectId: string): readonly GithubPr[];
}

/**
 * The merged pull request that resolved a filed proposal's issue, or null while that can't be
 * established. The issue must be closed with GitHub's reason `completed` (a closed issue without
 * a reason stays filed), and a merged pull request that links it must have been merged at most
 * `CLOSED_BY_MERGE_MS` before the issue closed. The synced data doesn't say which pull request
 * closed an issue, and a link may be only a closing keyword in the body (which closes nothing
 * when the pull request goes to another branch), so the times are the evidence: an issue a person
 * closed later, after a pull request that named it, stays filed.
 */
export function resolvingPr(
  github: ClosureReader,
  projectId: string,
  issue: number,
): number | null {
  const read = github.issue(projectId, issue);
  if (read?.state !== "closed" || read.stateReason !== "completed" || !read.closedAt) return null;
  const closed = Date.parse(read.closedAt);
  const pr = github.closedPrs(projectId).find((p) => {
    if (p.state !== "merged" || !p.mergedAt || !p.linkedIssues.includes(issue)) return false;
    const merged = Date.parse(p.mergedAt);
    return closed >= merged && closed - merged <= CLOSED_BY_MERGE_MS;
  });
  return pr?.number ?? null;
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
      mergedPrClosing: (projectId, issue) => mergedPrClosing(s, projectId, issue),
      sharedChecks: (projectId) => sharedOf(s).incoming(projectId),
      log: (message) => console.warn(`[codeharden] ${message}`),
    });
    services.set(s, service);
  }
  return service;
}

/** The merged pull request that resolved an issue, from the synced GitHub data. */
function mergedPrClosing(s: AppServices, projectId: string, issue: number): number | null {
  return resolvingPr(
    {
      issue: (p, n) => s.github.data.issue(p, n) ?? null,
      closedPrs: (p) => s.github.data.prs(p, "closed", 200),
    },
    projectId,
    issue,
  );
}

/** The app's service for lessons and checks across projects (phase 6), made on first use. */
export function sharedOf(s: AppServices): SharedLearningService {
  let service = shared.get(s);
  if (service) return service;
  const ctx = s.factory.ctx;
  const verification = verificationOf(s);
  service = new SharedLearningService(verification.db, {
    now: () => ctx.now(),
    projects: () =>
      s.projects
        .list({ includeArchived: true })
        .map((p) => ({ id: p.id, name: p.name, archived: p.archivedAt !== null })),
    learnFromReviews: (projectId) =>
      ctx.store.loopOrNew(projectId, ctx.now()).tuning.learnFromReviews,
    confirmedTools: (projectId) => verification.settings.project(projectId).outsideReviewers.names,
    prExample: async (projectId, pr) => {
      if (!hasGithubRepository(s.github, projectId)) return null;
      const raw = await s.github.getPrDetails(githubPrId(projectId, pr));
      const { owner, repo } = s.github.githubRepo(projectId);
      return {
        url: `https://github.com/${owner}/${repo}/pull/${pr}`,
        paths: raw.files.map((f) => f.path),
      };
    },
    tellPm: async (projectId, text) => {
      // An existing PM thread only: no session is started to deliver a proposal.
      const pm = pmRecipient(undefined, s.sessionRepo.list({ projectId, role: "pm" }));
      if (!pm) return false;
      await s.sessions.send(
        pm.id,
        { input: { text, attachments: [], from: "factory" }, whenBusy: "queue" },
        "factory",
      );
      return true;
    },
    trustedIssues: async (projectId) => {
      if (!hasGithubRepository(s.github, projectId)) return [];
      const project = s.projects.get(projectId);
      const trusted = trustedLogins(project.factoryLimits, await ctx.github.viewerLogin());
      return [
        ...s.github.data.issues(projectId, "open", 500),
        ...s.github.data.issues(projectId, "closed", 500),
      ]
        .filter((i) => isTrustedAuthor(i.author, trusted))
        .map((i) => ({ number: i.number, body: i.body ?? "" }));
    },
    resolved: (projectId, issue) => {
      const pr = mergedPrClosing(s, projectId, issue);
      const mergedAt = pr === null ? null : s.github.data.pr(projectId, pr)?.mergedAt;
      return pr !== null && mergedAt ? { pr, mergedAt } : null;
    },
    log: (message) => console.warn(`[codeharden] ${message}`),
  });
  shared.set(s, service);
  return service;
}

/**
 * Start the learning loop beside verification: lessons reach briefs and system prompts through
 * `brief-lessons.ts`, and a pass runs every ten minutes. Stopped with verification.
 */
export function startHardenLearning(s: AppServices): void {
  if (running.has(s)) return;
  setVerificationLessonSource({
    // The project's own lessons, then the global ones a person confirmed (phase 6), in one cap.
    lessons: (projectId) =>
      sharedOf(s).briefTexts(projectId, learningOf(s).briefLessonTexts(projectId)),
    modeActive: (projectId) => verificationOf(s).modeActive(projectId),
  });
  // One pass at a time: the shared pass awaits GitHub and the PMs' messages.
  let busy = false;
  const run = async () => {
    try {
      learningOf(s).pass();
    } catch (error) {
      console.warn(`[codeharden] verification: learning pass: ${errorMessage(error)}`);
    }
    try {
      await sharedOf(s).pass();
    } catch (error) {
      console.warn(`[codeharden] verification: shared pass: ${errorMessage(error)}`);
    }
  };
  const pass = () => {
    if (busy) return;
    busy = true;
    // `run` catches its own failures; the timers never see a rejection.
    void run().finally(() => {
      busy = false;
    });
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
export function thisComputer(c: Parameters<typeof isRemoteRequest>[0], what: string): void {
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
