import { githubPrId, isCloudBackendId, StartSessionRequest } from "@codeden/contracts";
import { systemTestJobDeps, TestJob } from "@codeden/providers";
import type { AppServices } from "../../services/container";
import { raiseInbox, visionOf } from "../../services/factory/context";
import { runAudit } from "../../services/factory/outcomes";
import { isTrustedAuthor, trustedLogins } from "../../services/factory/trust";
import { githubCloneUrl } from "../../services/git-broker";
import type { RunnerPort } from "../../services/runner-port";
import { sessionWorkdir } from "../../services/sessions/workdir";
import { syncRuleStatus } from "../dashboard/services-deps";
import { hasGithubRepository } from "../github-project";
import { resolveReviewBase } from "../review-base";
import { HardenSandboxService } from "../sandboxes/wrapper";
import { FIX_WORK_KEY_PREFIX, REVIEW_WORK_KEY_PREFIX } from "./active-run";
import { auditHead, dependencyBlobs } from "./audit-head";
import { VERIFICATION_STATUS_CONTEXT } from "./ci";
import { WORKFLOW_LIMITS } from "./ci-patterns";
import { workflowReader } from "./ci-reader";
import { runInSandbox } from "./local-tests-sandbox";
import { readOutside } from "./outside-read";
import { REGRESSION_LABEL } from "./page-actions";
import type { VerificationPorts } from "./ports";
import { readRequiredChecks } from "./required-checks";
import { pickForVerification } from "./reviewer-pick";
import { githubTrackPort } from "./track/github";

/** Who starts verification's sessions: a mark of its own, outside the factory's. */
const VERIFY_STARTER = { kind: "pm", id: "harden-verification" } as const;

/** Commit statuses read per head at most: 100 a page (GitHub keeps 1,000 per commit and context). */
const COMBINED_STATUS_PAGES = 10;

/** Where GitHub Actions reads workflows, and how many files are read from it at most. */
const WORKFLOWS_DIR = ".github/workflows";
const MAX_WORKFLOW_FILES = 50;

const input = (text: string) => ({ text, attachments: [], from: "factory" as const });

/**
 * The PM session a report goes to: the one that asked, while it isn't archived, else the
 * project's current PM; none when neither can be reached.
 */
export function pmRecipient<T extends { archivedAt?: string | null }>(
  asked: T | undefined,
  pms: readonly T[],
): T | undefined {
  if (asked && !asked.archivedAt) return asked;
  return pms.find((x) => !x.archivedAt);
}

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

  // Every page: a failure or a check still running on a later page counts too.
  const headChecks = async (projectId: string, sha: string) => {
    const { owner, repo: name } = repo(projectId);
    return run(async (o) => {
      const page = { owner, repo: name, ref: sha, per_page: 100 };
      // The combined status isn't a list response: `paginate` keeps its wrapper (its `state`,
      // not each status's `context`), so its `statuses` are read page by page here.
      const combined = async () => {
        const all: Array<{ context: string; state: string }> = [];
        for (let n = 1; n <= COMBINED_STATUS_PAGES; n += 1) {
          const { data } = await o.rest.repos.getCombinedStatusForRef({ ...page, page: n });
          all.push(...data.statuses);
          if (data.statuses.length < page.per_page || all.length >= data.total_count) break;
        }
        return all;
      };
      const [statuses, checkRuns] = await Promise.all([
        combined(),
        o.paginate(o.rest.checks.listForRef, page),
      ]);
      return {
        statuses: statuses.map((st) => ({ context: st.context, state: st.state })),
        runs: checkRuns.map((r) => ({
          name: r.name,
          status: r.status,
          conclusion: r.conclusion ?? null,
          app: r.app?.slug ?? null,
          appId: r.app?.id ?? null,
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
    auditHead: (command, projectId, sha) =>
      auditHead(ctx.exec, s.projects.get(projectId).path, sha, (cwd) =>
        runAudit(ctx, command, cwd),
      ),
    dependencyBlobs: (projectId, sha) =>
      dependencyBlobs(ctx.exec, s.projects.get(projectId).path, sha),
    // Fetched into the project's own repository, which the reviewer's worktree shares (#230).
    reviewBase: (projectId, pr) =>
      resolveReviewBase(
        ctx.exec,
        {
          cwd: s.projects.get(projectId).path,
          baseBranch: pr.baseBranch,
          headBranch: pr.headBranch,
          head: pr.headSha,
        },
        (message) => console.warn(`[codeharden] verification: ${message}`),
      ),
    localTests: async (spec, signal) => {
      if (spec.sessionId === null) {
        // This computer: a detached checkout of the head in the project's repository.
        const job = new TestJob(
          { ...spec, repo: s.projects.get(spec.projectId).path },
          systemTestJobDeps(),
        );
        const stop = () => void job.stop();
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        try {
          return await job.done;
        } finally {
          signal.removeEventListener("abort", stop);
        }
      }
      // The review session's sandbox, through its own runner (looked up at every call).
      const session = s.sessionRepo.find(spec.sessionId)?.session;
      const cwd = session ? (session.worktreePath ?? session.cwd) : null;
      if (!cwd) return { gone: "the review session has no checkout in its sandbox" };
      const sessionId = spec.sessionId;
      return runInSandbox(
        (command, timeoutMs) =>
          s.runners
            .forSession(sessionId)
            .request(command as Parameters<RunnerPort["request"]>[0], timeoutMs),
        { ...spec, sessionId },
        signal,
        {
          cwd,
          pollMs: 10_000,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: () => Date.now(),
        },
      );
    },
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
    closeInbox: (id, note) => {
      const open = ctx.inbox.find(id);
      if (open?.status === "open") ctx.inbox.close(open, "resolved", { note });
    },
    inboxOpen: (id) => ctx.inbox.find(id)?.status === "open",
    inboxRaised: (id) => !!ctx.inbox.find(id),
    message: (item) => raiseInbox(ctx, { ...item, kind: "message", notify: "factory" }),
    track: githubTrackPort(s),
    workflows: workflowReader(),
    tellPm: async (projectId, text, sessionId) => {
      const pm = pmRecipient(
        sessionId ? s.sessionRepo.find(sessionId)?.session : undefined,
        s.sessionRepo.list({ projectId, role: "pm" }),
      );
      if (!pm) return false;
      await s.sessions.send(pm.id, { input: input(text), whenBusy: "queue" }, "factory");
      return true;
    },
    github: {
      isGithubProject: (projectId) => hasGithubRepository(s.github, projectId),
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
      mergeability: async (projectId, number) => {
        const { owner, repo: name } = repo(projectId);
        const pr = await run(
          async (o) => (await o.rest.pulls.get({ owner, repo: name, pull_number: number })).data,
        );
        return {
          state: pr.merged ? "merged" : pr.state === "open" ? "open" : "closed",
          headSha: pr.head.sha,
          headBranch: pr.head.ref,
          headRepo: pr.head.repo?.full_name ?? null,
          baseBranch: pr.base.ref,
          // GitHub's null: still computing (it starts when asked).
          mergeable: pr.mergeable === null ? "unknown" : pr.mergeable ? "mergeable" : "conflicting",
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
      isOwn: async (projectId, number) => {
        const { owner, repo: name } = repo(projectId);
        const [viewer, pr] = await Promise.all([
          ctx.github.viewerLogin(),
          run(
            async (o) => (await o.rest.pulls.get({ owner, repo: name, pull_number: number })).data,
          ),
        ]);
        const trusted = trustedLogins(s.projects.get(projectId).factoryLimits, viewer);
        return (
          pr.head.repo?.full_name.toLowerCase() === `${owner}/${name}`.toLowerCase() &&
          isTrustedAuthor(pr.user?.login ?? null, trusted)
        );
      },
      workflowFiles: async (projectId, ref) => {
        const { owner, repo: name } = repo(projectId);
        return run(async (o) => {
          const { data: listing } = await o.rest.repos.getContent({
            owner,
            repo: name,
            path: WORKFLOWS_DIR,
            ref,
          });
          if (!Array.isArray(listing)) throw new Error(`${WORKFLOWS_DIR} isn't a folder`);
          const files = listing.filter((f) => /\.ya?ml$/.test(f.name));
          // Never a partial set: a file not read might be the one that reports a listed check.
          if (files.some((f) => f.type !== "file") || files.length > MAX_WORKFLOW_FILES) {
            throw new Error(`${WORKFLOWS_DIR} can't be read whole`);
          }
          // Too much together: none is judged, so none is fetched.
          if (files.reduce((n, f) => n + f.size, 0) > WORKFLOW_LIMITS.totalChars) {
            return files.map((f) => ({ path: f.path, text: null }));
          }
          return Promise.all(
            files.map(async (f) => {
              // Too large to judge its filters: every listed check stays required.
              if (f.size > WORKFLOW_LIMITS.fileChars) return { path: f.path, text: null };
              const { data } = await o.rest.repos.getContent({
                owner,
                repo: name,
                path: f.path,
                ref,
              });
              if (Array.isArray(data) || !("content" in data) || data.encoding !== "base64") {
                throw new Error(`${f.path} can't be read`);
              }
              return { path: f.path, text: Buffer.from(data.content, "base64").toString("utf8") };
            }),
          );
        });
      },
      workflowRuns: async (projectId, sha) => {
        const { owner, repo: name } = repo(projectId);
        const runs = await run((o) =>
          o.paginate(o.rest.actions.listWorkflowRunsForRepo, {
            owner,
            repo: name,
            head_sha: sha,
            per_page: 100,
          }),
        );
        return runs.map((w) => ({
          id: w.id,
          name: w.name ?? String(w.id),
          attempt: w.run_attempt ?? 1,
          status: w.status ?? "",
          conclusion: w.conclusion ?? null,
        }));
      },
      rerunFailedJobs: async (projectId, workflowRunId) => {
        const { owner, repo: name } = repo(projectId);
        await run((o) =>
          o.rest.actions.reRunWorkflowFailedJobs({ owner, repo: name, run_id: workflowRunId }),
        );
      },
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
        // Only merges into the default branch, filtered in the query so its row limit counts only
        // them: a merge into another branch could drop a check from the intersection.
        const { defaultBranch } = repo(projectId);
        const merged = s.github.data
          .prs(projectId, "closed", 50, defaultBranch)
          .filter((p) => p.state === "merged" && p.headSha)
          .slice(0, limit);
        return Promise.all(merged.map((p) => headChecks(projectId, p.headSha as string)));
      },
      requiredChecks: (projectId) => run((o) => readRequiredChecks(o, repo(projectId))),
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
          ? {
              title: pr.title,
              body: pr.body ?? "",
              mergeSha: pr.merge_commit_sha,
              baseBranch: pr.base.ref,
              headSha: pr.head.sha,
            }
          : null;
      },
      hasOpenPr: async (projectId, branch) => {
        const { owner, repo: name } = repo(projectId);
        const open = await run(
          async (o) =>
            (
              await o.rest.pulls.list({
                owner,
                repo: name,
                head: `${owner}:${branch}`,
                state: "open",
                per_page: 1,
              })
            ).data,
        );
        return open.length > 0;
      },
      outside: (projectId, number) => readOutside(run, repo(projectId), number),
      compare: async (projectId, from, to) => {
        const { owner, repo: name } = repo(projectId);
        const cmp = await run(
          async (o) =>
            (
              await o.rest.repos.compareCommitsWithBasehead({
                owner,
                repo: name,
                basehead: `${from}...${to}`,
              })
            ).data,
        );
        return new Map((cmp.files ?? []).map((f) => [f.filename, f.patch ?? null]));
      },
      descends: async (projectId, from, to) => {
        const { owner, repo: name } = repo(projectId);
        const cmp = await run(
          async (o) =>
            (
              await o.rest.repos.compareCommitsWithBasehead({
                owner,
                repo: name,
                basehead: `${from}...${to}`,
                per_page: 1,
              })
            ).data,
        );
        return cmp.status === "ahead" || cmp.status === "identical";
      },
      pushPaths: async (projectId, from, to) => {
        const { owner, repo: name } = repo(projectId);
        const cmp = await run(
          async (o) =>
            (
              await o.rest.repos.compareCommitsWithBasehead({
                owner,
                repo: name,
                basehead: `${from}...${to}`,
              })
            ).data,
        );
        // GitHub lists at most 300 files: a list that may be cut short is no answer (empty, which
        // leaves the push's docs-only reading unknown).
        if (!cmp.files || cmp.files.length >= 300) return [];
        // A renamed file's old path counts too: a code file moved into docs isn't a docs push.
        return cmp.files.flatMap((f) =>
          f.previous_filename ? [f.filename, f.previous_filename] : [f.filename],
        );
      },
      merges: (projectId) =>
        s.github.data
          .prs(projectId, "closed", 2_000)
          .flatMap((p) =>
            p.state === "merged" && p.mergedAt ? [{ number: p.number, mergedAt: p.mergedAt }] : [],
          ),
      regressionIssues: (projectId) =>
        s.github.data
          // Every open issue, so a `regression` issue beyond the usual 500 newest isn't missed.
          .issues(projectId, "open", Number.MAX_SAFE_INTEGER)
          .filter((i) => i.labels.some((l) => l.toLowerCase() === REGRESSION_LABEL))
          .map((i) => ({ number: i.number, author: i.author, title: i.title, body: i.body ?? "" })),
    },
    events: { listAfter: (afterSeq, limit) => s.store.listAfter(afterSeq, limit) },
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
        // A sandbox clone has no worktree path: its checkout is the session's own folder.
        const cwd = session.worktreePath ?? session.cwd;
        if (!cwd || !session.branch) return null;
        const branches = await s.runners
          .forSession(session.id)
          .request({ name: "git.branches", cwd }, 30_000);
        return (
          branches.branches.find((b) => !b.remote && b.name === session.branch)?.commit ?? null
        );
      },
      fetchPrHead: async (session, number, sha) => {
        const cwd = session.worktreePath ?? session.cwd;
        if (!cwd || !session.branch || !session.projectId) {
          return { commit: null, checkedOut: false, detail: "the reviewer has no checkout yet" };
        }
        // The base repository's own URL, from the server's record: never one a pull request names.
        const { owner, repo: name } = repo(session.projectId);
        return s.runners.forSession(session.id).request(
          {
            name: "harden.git.fetchPr",
            cwd,
            url: githubCloneUrl(owner, name),
            number,
            sha,
            branch: session.branch,
          },
          11 * 60_000,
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
      reviewer: (projectId, author, opts) => {
        const choice = pickForVerification(
          {
            sessions: ctx.sessions,
            tuning: ctx.store.loopOrNew(projectId, ctx.now()).tuning,
            windows: s.usage.rateLimitWindows(),
            nowMs: ctx.now().getTime(),
          },
          author,
          opts?.retry ?? false,
        );
        return choice.wait
          ? { wait: choice.note }
          : { ...choice, crossProvider: choice.provider !== author.provider };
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
            // A reviewer's effort for its change class (phase 4b); otherwise the default.
            ...(spec.effort ? { effort: spec.effort } : {}),
            purpose: `${spec.kind === "review" ? "Verification review" : "Verification fix"}: #${spec.prNumber}`,
            workKey: `${prefix}${spec.runId}`,
            title: spec.title,
            workspace: {
              mode: "worktree",
              // A reviewer's own branch at the exact head commit; a fixer works on the head branch.
              branch:
                spec.kind === "review"
                  ? `codeden/verify-${spec.prNumber}-${spec.runId.slice(0, 6)}`
                  : spec.headBranch,
              baseRef: spec.baseRef,
              fetch: true,
            },
            // An outside reviewer starts idle, read-only, in the sandbox: its brief waits for its place.
            ...(spec.sandbox ? { autonomy: "read_only", hardenPlacement: spec.sandbox } : {}),
            ...(spec.brief ? { input: input(spec.brief) } : {}),
          }),
        );
        // Queued behind a sandbox's limit is accepted work: the session exists and starts later,
        // so the run keeps it (and stops it when the run ends).
        if (res.status === "started" || res.status === "queued") return res.sessionId;
        throw new Error("another session already holds this work");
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
      failure: (sessionId) => {
        const session = s.sessionRepo.find(sessionId)?.session;
        if (session?.status !== "failed") return null;
        const last = s.sessionRepo.rootTurnIds(session).at(-1);
        const error = last ? s.sessionRepo.turn(sessionId, last)?.error : null;
        return error?.message ?? "its session failed";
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
      // Preflight reads through the session's own runner, as `createPullRequest` does.
      uncommitted: async (session) =>
        (
          await s.runners
            .forSession(session.id)
            .request({ name: "git.status", cwd: sessionWorkdir(session) }, 30_000)
        ).files.length,
      remoteCommit: async (session, ref) => {
        const res = await s.runners
          .forSession(session.id)
          .request(
            { name: "git.branches", cwd: sessionWorkdir(session), includeRemote: true },
            30_000,
          );
        return res.branches.find((b) => b.remote && b.name === ref)?.commit ?? null;
      },
      diffToWorkingTree: async (session, fromRef) => {
        const res = await s.runners
          .forSession(session.id)
          .request({ name: "git.diff", cwd: sessionWorkdir(session), fromRef }, 2 * 60_000);
        return { diff: res.diff, files: res.files ?? [] };
      },
    },
  };
}
