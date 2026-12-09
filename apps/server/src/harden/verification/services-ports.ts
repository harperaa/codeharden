import { githubPrId, isCloudBackendId, StartSessionRequest } from "@codeden/contracts";
import type { AppServices } from "../../services/container";
import { raiseInbox, visionOf } from "../../services/factory/context";
import { runAudit } from "../../services/factory/outcomes";
import { pickReviewer } from "../../services/factory/reviewer-choice";
import { syncRuleStatus } from "../dashboard/services-deps";
import { HardenSandboxService } from "../sandboxes/wrapper";
import { FIX_WORK_KEY_PREFIX, REVIEW_WORK_KEY_PREFIX } from "./active-run";
import { VERIFICATION_STATUS_CONTEXT } from "./ci";
import type { VerificationPorts } from "./ports";

/** Who starts verification's sessions: a mark of its own, outside the factory's. */
const VERIFY_STARTER = { kind: "pm", id: "harden-verification" } as const;

const input = (text: string) => ({ text, attachments: [], from: "factory" as const });

/**
 * The real ports, over the app's services (`docs/codeharden-verification-design.md` §3.1). GitHub
 * is read through the verification's own calls and the factory's port (`s.factory.ctx`), never
 * changed; sessions start through the normal session service.
 */
export function servicesPorts(s: AppServices): VerificationPorts {
  const ctx = s.factory.ctx;
  const repo = (projectId: string) => s.github.githubRepo(projectId);
  const run = <T>(fn: Parameters<typeof s.github.client.run<T>>[0]) => s.github.client.run(fn);
  const placement = (sessionId: string) =>
    s.sandboxes instanceof HardenSandboxService ? s.sandboxes.placements.get(sessionId) : undefined;

  const headChecks = async (projectId: string, sha: string) => {
    const { owner, repo: name } = repo(projectId);
    return run(async (o) => {
      const [combined, runs] = await Promise.all([
        o.rest.repos.getCombinedStatusForRef({ owner, repo: name, ref: sha }),
        o.rest.checks.listForRef({ owner, repo: name, ref: sha, per_page: 100 }),
      ]);
      return {
        statuses: combined.data.statuses.map((st) => ({ context: st.context, state: st.state })),
        runs: runs.data.check_runs.map((r) => ({
          name: r.name,
          status: r.status,
          conclusion: r.conclusion ?? null,
          app: r.app?.slug ?? null,
        })),
      };
    });
  };

  return {
    now: () => ctx.now(),
    projects: () => s.projects.list(),
    ciGraceMs: ctx.ciGraceMs,
    tuning: (projectId) => ctx.store.loopOrNew(projectId, ctx.now()).tuning,
    areas: (projectId) => visionOf(s.projects.get(projectId)).parsed.protectedAreas,
    audit: (command, cwd) => runAudit(ctx, command, cwd),
    log: (message) => console.warn(`[codeharden] ${message}`),
    factoryItem: (projectId, number) => {
      const item = ctx.store.items(projectId).find((i) => i.pr?.number === number);
      return item ? { title: item.title, stage: item.stage, checks: item.checks } : null;
    },
    inbox: (item) =>
      raiseInbox(ctx, {
        id: item.id,
        kind: "pr_review",
        notify: "needs_you",
        projectId: item.projectId,
        title: item.title,
        body: item.body,
        pr: ctx.github.prRef(item.projectId, item.prNumber),
      }),
    tellPm: async (projectId, text, sessionId) => {
      const pm =
        (sessionId ? s.sessionRepo.find(sessionId)?.session : undefined) ??
        s.sessionRepo.list({ projectId, role: "pm" }).find((x) => !x.archivedAt);
      if (!pm) return;
      await s.sessions.send(pm.id, { input: input(text), whenBusy: "queue" }, "factory");
    },
    github: {
      isGithubProject: (projectId) => ctx.github.isGithubProject(projectId),
      repo: (projectId) => {
        const r = repo(projectId);
        return { fullName: `${r.owner}/${r.repo}`, defaultBranch: r.defaultBranch };
      },
      viewerLogin: () => ctx.github.viewerLogin(),
      read: async (projectId, number) => {
        const { owner, repo: name } = repo(projectId);
        const pr = await run(
          async (o) => (await o.rest.pulls.get({ owner, repo: name, pull_number: number })).data,
        );
        const statuses = await run(
          async (o) =>
            (
              await o.rest.repos.listCommitStatusesForRef({
                owner,
                repo: name,
                ref: pr.head.sha,
                per_page: 100,
              })
            ).data,
        );
        return {
          number,
          state: pr.merged ? "merged" : pr.state === "open" ? "open" : "closed",
          draft: pr.draft ?? false,
          baseBranch: pr.base.ref,
          headBranch: pr.head.ref,
          headSha: pr.head.sha,
          headRepo: pr.head.repo?.full_name ?? null,
          author: pr.user?.login ?? null,
          title: pr.title,
          labels: pr.labels.map((l) => l.name),
          quarantine: syncRuleStatus(statuses).text,
        };
      },
      details: async (projectId, number) => {
        const pr = await ctx.github.prDetails(projectId, number);
        const raw = await s.github.getPrDetails(githubPrId(projectId, number));
        return {
          ...pr,
          addedFiles: raw.files.filter((f) => f.status === "added").map((f) => f.path),
        };
      },
      evidence: (projectId, number) => ctx.github.evidence(projectId, number, null),
      headChecks,
      postStatus: async (projectId, sha, state, description) => {
        const { owner, repo: name } = repo(projectId);
        await run((o) =>
          o.rest.repos.createCommitStatus({
            owner,
            repo: name,
            sha,
            state,
            description,
            context: VERIFICATION_STATUS_CONTEXT,
          }),
        );
      },
      mergedHeads: async (projectId, limit) => {
        const merged = s.github.data
          .prs(projectId, "closed", 50)
          .filter((p) => p.state === "merged" && p.headSha)
          .slice(0, limit);
        return Promise.all(merged.map((p) => headChecks(projectId, p.headSha as string)));
      },
      commenters: (projectId, number) => ctx.github.commenters(projectId, number, { pr: true }),
      openPrs: (projectId) =>
        s.github.data
          .prs(projectId, "open")
          .map((p) => ({ number: p.number, headSha: p.headSha, sessionId: p.sessionId })),
      mergedPr: async (projectId, number) => {
        const { owner, repo: name } = repo(projectId);
        const pr = await run(
          async (o) => (await o.rest.pulls.get({ owner, repo: name, pull_number: number })).data,
        );
        return pr.merged && pr.merge_commit_sha
          ? { title: pr.title, body: pr.body ?? "", mergeSha: pr.merge_commit_sha }
          : null;
      },
    },
    sessions: {
      get: (id) => s.sessionRepo.find(id)?.session ?? null,
      byWorkKey: (projectId, workKey) =>
        s.sessionRepo.list({ projectId, role: "agent" }).find((x) => x.workKey === workKey) ?? null,
      linked: (projectId, number, headBranch) => {
        const pr = s.github.data.pr(projectId, number);
        const byPr = pr?.sessionId ? s.sessionRepo.find(pr.sessionId)?.session : undefined;
        return (
          byPr ??
          s.sessionRepo.list({ projectId, role: "agent" }).find((x) => x.branch === headBranch) ??
          null
        );
      },
      branchTip: async (session) => {
        if (!session.worktreePath || !session.branch) return null;
        const branches = await s.runners
          .forSession(session.id)
          .request({ name: "git.branches", cwd: session.worktreePath }, 30_000);
        return (
          branches.branches.find((b) => !b.remote && b.name === session.branch)?.commit ?? null
        );
      },
      isAncestor: async (session, sha, tip) => {
        if (!session.projectId) return false;
        const res = await ctx.exec("git", ["merge-base", "--is-ancestor", sha, tip], {
          cwd: s.projects.get(session.projectId).path,
          timeoutMs: 30_000,
        });
        return res.code === 0;
      },
      place: (sessionId) => {
        const backend = placement(sessionId);
        if (backend === undefined) return "unknown";
        return backend === "docker" || isCloudBackendId(backend) ? "sandbox" : "local";
      },
      sandboxFor: (projectId) => {
        const backend = s.projects.get(projectId).execution?.backend;
        return backend && (backend === "docker" || isCloudBackendId(backend)) ? backend : null;
      },
      reviewer: (projectId, author) => {
        const choice = pickReviewer({
          author,
          tuning: ctx.store.loopOrNew(projectId, ctx.now()).tuning,
          available: ctx.sessions.providers(),
          unavailable: ctx.sessions.unavailable(),
          name: (id) => ctx.sessions.displayName(id),
        });
        return choice.wait ? { wait: choice.note } : choice;
      },
      start: async (spec) => {
        const prefix = spec.kind === "review" ? REVIEW_WORK_KEY_PREFIX : FIX_WORK_KEY_PREFIX;
        const res = await s.sessions.start(
          StartSessionRequest.parse({
            role: "agent",
            startedBy: VERIFY_STARTER,
            projectId: spec.projectId,
            ...(spec.provider !== "auto" ? { provider: spec.provider } : {}),
            ...(spec.model ? { model: spec.model } : {}),
            purpose: `${spec.kind === "review" ? "Verification review" : "Verification fix"}: #${spec.prNumber}`,
            workKey: `${prefix}${spec.runId}`,
            title: spec.title,
            workspace:
              spec.kind === "review"
                ? {
                    mode: "worktree",
                    branch: `codeden/verify-${spec.prNumber}-${spec.runId.slice(0, 6)}`,
                    baseRef: `origin/${spec.headBranch}`,
                    fetch: true,
                  }
                : {
                    mode: "worktree",
                    branch: spec.headBranch,
                    baseRef: `origin/${spec.headBranch}`,
                    fetch: true,
                  },
            // An outside reviewer starts idle, read-only, in the sandbox: its brief waits for its place.
            ...(spec.sandbox ? { autonomy: "read_only", hardenPlacement: spec.sandbox } : {}),
            ...(spec.brief ? { input: input(spec.brief) } : {}),
          }),
        );
        if (res.status !== "started") throw new Error("another session already holds this work");
        return res.sessionId;
      },
      message: async (sessionId, text) => {
        await s.sessions.send(sessionId, { input: input(text), whenBusy: "queue" }, "factory");
      },
      stop: async (sessionId) => {
        await s.sessions.stop(sessionId);
      },
      idle: (sessionId) => {
        const session = s.sessionRepo.find(sessionId)?.session;
        return (
          !!session &&
          !["running", "starting", "queued"].includes(session.status) &&
          !s.sessions.hasOutbox(sessionId)
        );
      },
      usable: (sessionId) => {
        const session = s.sessionRepo.find(sessionId)?.session;
        if (!session || session.archivedAt || session.status === "failed") return false;
        return ctx.sessions.runnable(session.provider).runnable;
      },
      cost: (ids) => {
        const turns = ctx.usage.turnsOf?.(new Set(ids));
        if (!turns) return null;
        return Math.round(turns.reduce((sum, t) => sum + t.costUsd, 0) * 1e6) / 1e6;
      },
    },
  };
}
