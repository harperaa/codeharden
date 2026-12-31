import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DiffFileStat,
  FactoryTuning,
  type MergeCheck,
  type Session,
  type VerificationLocalJobResult,
  type VerificationReviewSubmission,
} from "@codeden/contracts";
import type { DependencyBlob } from "../../src/harden/verification/audit-head";
import type { HeadChecks } from "../../src/harden/verification/ci";
import { expectedJobs, notApplicableChecks } from "../../src/harden/verification/ci-filters";
import type { WorkflowReader } from "../../src/harden/verification/ci-reader";
import type { HeadWorkflowRun } from "../../src/harden/verification/ci-rerun";
import type {
  LocalJobSpec,
  MergedPr,
  OutsideRead,
  PrRead,
  StartSpec,
  VerificationPorts,
} from "../../src/harden/verification/ports";
import { VerificationService } from "../../src/harden/verification/service";
import type { TrackPort } from "../../src/harden/verification/track/ports";
import type { Commenter } from "../../src/services/factory/github-port";
import { project } from "./dashboard-env";

/**
 * A verification service over real SQLite in a temp home and scripted ports: one GitHub project
 * `p1` (`acme/p1`, a software factory), pull request #7 opened by the session `owner`, CI that
 * passes, and sessions that only record what was asked of them. Tests change `state` and call
 * `settle()` to let the run take its steps.
 */

export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);
export const T0_MS = Date.parse("2026-12-01T10:00:00.000Z");

export interface VPr extends PrRead {
  body: string;
  files: string[];
}

export const passing = (): HeadChecks => ({
  runs: [{ name: "test", status: "completed", conclusion: "success", app: "github-actions" }],
  statuses: [],
});
export const failing = (): HeadChecks => ({
  runs: [{ name: "test", status: "completed", conclusion: "failure", app: "github-actions" }],
  statuses: [],
});

export const APPROVE: VerificationReviewSubmission = {
  verdict: "approve",
  summary: "Looks right",
  criteria: [],
  vision: { aligned: true },
  tests: { adequate: true },
  security: { concerns: [] },
  lessons: [],
  findings: [],
} as unknown as VerificationReviewSubmission;

export const CHANGES: VerificationReviewSubmission = {
  ...APPROVE,
  verdict: "request_changes",
  summary: "Off by one",
  findings: [{ cause: "defect", path: "src/a.ts", text: "The loop stops one short" }],
} as VerificationReviewSubmission;

/** The reader's answers without its thread (`harden-verification-ci-reader.test.ts` has that). */
export const inlineReader = (): WorkflowReader => ({
  expected: async (files, event, change) => expectedJobs(files, event, change),
  notApplicable: async (input) => notApplicableChecks(input),
});

export function createVerificationEnv(
  opts: { /** Nobody ever chose the mode. */ untouched?: boolean; track?: TrackPort } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "harden-verification-svc-"));
  const state = {
    nowMs: T0_MS,
    project: project("p1", { autonomyMode: "software_factory" }),
    pr: {
      number: 7,
      state: "open",
      draft: false,
      baseBranch: "main",
      headBranch: "codeden/feature",
      headSha: SHA_A,
      headRepo: "acme/p1",
      author: "me",
      title: "Add a feature",
      labels: [],
      quarantine: null,
      body: "Does it.\n\n## Test results\n\nall pass",
      files: ["src/a.ts", "src/a.test.ts"],
    } as VPr,
    checks: new Map<string, HeadChecks>(),
    /** GitHub Actions workflow runs by head (phase 4b's CI re-run); none listed by default. */
    workflowRuns: new Map<string, HeadWorkflowRun[]>(),
    /** Workflow runs whose failed jobs were re-run, in order. */
    reruns: [] as number[],
    /** GitHub refuses a re-run while true. */
    failRerun: false,
    /** The project's protected topics (stage 0 reads the title and body for them). */
    topics: [] as string[],
    posted: [] as Array<{ sha: string; state: string; description: string }>,
    sessions: new Map<string, Session>(),
    started: [] as StartSpec[],
    messages: [] as Array<{ sessionId: string; text: string }>,
    stopped: [] as string[],
    inbox: [] as Array<{ id: string; title: string; body: string }>,
    /** Inbox messages that ask nothing, in order. */
    told: [] as Array<{ id: string; projectId: string; title: string; body: string }>,
    /** Inbox items resolved, in order, with the note. */
    closedInbox: [] as Array<{ id: string; note: string }>,
    /** Workflow files by ref (a head sha or a branch); a ref not listed: GitHub can't read it. */
    workflows: new Map<string, Array<{ path: string; text: string }>>(),
    /** Whether a pull request is the project's own (`isOwn`). */
    own: true,
    /** GitHub's count of the pull request's changed files; null: the list's length. */
    changedFiles: null as number | null,
    /** Lines the pull request adds, beside the 2 it deletes. */
    additions: 10,
    pm: [] as Array<{ text: string; sessionId?: string }>,
    busy: new Set<string>(),
    place: new Map<string, "sandbox" | "local" | "unknown">(),
    sandbox: null as string | null,
    factoryItem: null as { title: string; stage: string; checks: MergeCheck[] } | null,
    commenters: [] as Commenter[],
    merged: new Map<number, MergedPr>(),
    tuning: FactoryTuning.parse({}),
    linked: true,
    /** Session starts fail (the app stopping before a reviewer exists). */
    failStart: false,
    /** Heads the audit ran on, and why it was skipped when set. */
    audits: [] as string[],
    auditSkip: null as string | null,
    /** What the audit answers when it runs. */
    auditResult: { ok: true, detail: "clean" } as { ok: boolean; detail: string },
    /** While set, the audit waits for it before it answers. */
    auditHold: null as Promise<void> | null,
    /** The dependency files' blobs by head (audit reuse); a head not listed: unknown. */
    dependencyBlobs: new Map<string, DependencyBlob[]>(),
    /** Local test jobs asked for (phase 4b), in order. */
    localJobs: [] as LocalJobSpec[],
    /** Answers the local test jobs give, one per job, in order; then a pass. */
    localAnswers: [] as Array<VerificationLocalJobResult | { gone: string }>,
    /** A session's branch tip by id; otherwise the pull request's head. */
    tips: new Map<string, string | null>(),
    /** Status writes GitHub refuses while true. */
    failStatus: false,
    /** Reads of the pull request fail while true. */
    failRead: false,
    /** The next session start waits for this before it returns. */
    holdStart: null as Promise<void> | null,
    /** Reads of the outside review tools wait for this before they answer. */
    outsideHold: null as Promise<void> | null,
    /** While set, the runner's diff waits for it (a preflight in flight). */
    diffHold: null as Promise<void> | null,
    /** While set, a message to the PM waits for it (a report in flight); counted as asked. */
    pmHold: null as Promise<void> | null,
    pmCalls: 0,
    /** While set, GitHub's viewer login waits for it (an ownership read in flight). */
    viewerHold: null as Promise<void> | null,
    viewerCalls: 0,
    /** Reads of the outside review tools made so far. */
    outsideReads: 0,
    /** The review provider the scripted choice gives; null: none is available. */
    reviewerProvider: "codex" as string | null,
    /** The provider only a retry may pick (skipped after an earlier failure); null: none. */
    retryProvider: null as string | null,
    /** Sessions whose last turn failed, and why. */
    failures: new Map<string, string>(),
    /** Calls to `details` (each admission reads it once). */
    detailsCalls: 0,
    /** The head `details` describes; defaults to the pull request's. */
    detailsHead: null as string | null,
    /** What `refs/pull/<n>/head` reads as in a sandbox clone; defaults to the pull request's head. */
    prRef: null as string | null,
    /** `fetchPrHead` calls: the session and the head it was asked for. */
    fetches: [] as Array<{ sessionId: string; number: number; sha: string }>,
    /** Messages to sessions are refused while true. */
    failMessage: false,
    // Preflight (phase 2b): what the session's runner and GitHub answer.
    /** The branch already has an open pull request. */
    openPr: false,
    /** Files `git.status` lists as changed in the session's checkout. */
    uncommitted: 0,
    /** `origin/<base>` in the session's checkout; null: it can't be read. */
    baseSha: "c".repeat(40) as string | null,
    /** The runner's `git.diff` to the working tree. */
    diff: { diff: "", files: [] } as { diff: string; files: DiffFileStat[] },
    /** The `fromRef` of each `git.diff` (always to the working tree: no `toRef`). */
    diffs: [] as string[],
    /** The session's runner doesn't answer while true. */
    failRunner: false,
    /** GitHub's open pull request lookup fails while true. */
    failOpenPr: false,
    // Outside review tools (phase 2b).
    outside: { comments: [], alerts: [], unread: [] } as OutsideRead,
    /** Answers the outside read gives first, one per read, before `outside`. */
    outsideNext: [] as OutsideRead[],
    /** The pull request's state as `details` reports it (`ref.state`). */
    detailsState: "open" as "open" | "closed" | "merged" | "draft",
    /** While true, `details` merges the pull request on GitHub (later reads see it merged). */
    mergeOnDetails: false,
    /** File patches in a compare, by `<from>...<to>:<path>`. */
    patches: new Map<string, string>(),
    /** Compares fail while true. */
    failCompare: false,
    /** Compares wait for this before they answer. */
    compareHold: null as Promise<void> | null,
    /** Compares asked so far. */
    compares: 0,
    // Reuse (phase 4).
    /** The pull request's diff key by head (`details`); a head not listed has none (unknown). */
    diffKeys: new Map<string, string>(),
    /** `from...to` pairs GitHub says descend (`to` from `from`); others don't. */
    descends: new Set<string>(),
    /** The files a compare between two heads lists (phase 4b's related tests); empty: unknown. */
    pushPaths: [] as string[],
    /** Descent checks fail while true (GitHub can't say). */
    failDescends: false,
    /** Messages to the PM fail while true. */
    failPm: false,
    /** The project has no PM session while true: the port sends nothing and says so. */
    noPm: false,
    // Keeping verified pull requests mergeable (phase 4b).
    /** What GitHub says of the pull request's mergeability now. */
    mergeable: "mergeable" as "mergeable" | "conflicting" | "unknown",
    /** Mergeability reads made so far. */
    mergeabilityReads: 0,
    // The Verification page (phase 3).
    /** Merged pull requests as synced. */
    merges: [] as Array<{ number: number; mergedAt: string }>,
    /** Open issues labelled `regression`, as synced. */
    regressionIssues: [] as Array<{
      number: number;
      author: string | null;
      title: string;
      body: string;
    }>,
  };
  const owner = {
    id: "owner",
    projectId: "p1",
    provider: "fake",
    model: null,
    startedBy: { kind: "user" },
    workKey: "issue:7",
    worktreePath: "/tmp/p1-wt",
    branch: "codeden/feature",
    autonomy: "auto",
  } as unknown as Session;
  state.sessions.set(owner.id, owner);

  const ports: VerificationPorts = {
    now: () => new Date(state.nowMs),
    projects: () => [state.project],
    ciGraceMs: 5 * 60_000,
    tuning: () => state.tuning,
    areas: () => ({ globs: [], topics: state.topics }),
    auditHead: async (_command, _projectId, sha) => {
      state.audits.push(sha);
      if (state.auditHold) await state.auditHold;
      return state.auditSkip ? { skipped: state.auditSkip } : { ...state.auditResult };
    },
    dependencyBlobs: async (_projectId, sha) => state.dependencyBlobs.get(sha) ?? null,
    localTests: async (spec) => {
      state.localJobs.push(spec);
      const next = state.localAnswers.shift();
      return next ?? { state: "passed", failedFiles: null, detail: "ok" };
    },
    log: () => undefined,
    factoryItem: () => state.factoryItem,
    inbox: (item) => {
      state.inbox.push(item);
    },
    closeInbox: (id, note) => {
      if (ports.inboxOpen?.(id)) state.closedInbox.push({ id, note });
    },
    message: (item) => {
      state.told.push(item);
    },
    track: opts.track,
    workflows: inlineReader(),
    // Open: raised after it was last resolved.
    inboxOpen: (id) => {
      const raised = state.inbox.filter((i) => i.id === id).length;
      return raised > state.closedInbox.filter((i) => i.id === id).length;
    },
    inboxRaised: (id) => state.inbox.some((i) => i.id === id),
    tellPm: async (_projectId, text, sessionId) => {
      state.pmCalls += 1;
      if (state.pmHold) await state.pmHold;
      if (state.failPm) throw new Error("the PM can't be reached");
      // As the real port: no PM session, nothing sent.
      if (state.noPm) return false;
      state.pm.push({ text, sessionId });
      return true;
    },
    github: {
      isGithubProject: () => state.project.kind === "github",
      repo: () => ({ fullName: "acme/p1", defaultBranch: "main" }),
      viewerLogin: async () => {
        state.viewerCalls += 1;
        if (state.viewerHold) await state.viewerHold;
        return "me";
      },
      read: async () => {
        if (state.failRead) throw new Error("GitHub is down");
        return { ...state.pr };
      },
      mergeability: async () => {
        state.mergeabilityReads += 1;
        if (state.failRead) throw new Error("GitHub is down");
        return {
          state: state.pr.state,
          headSha: state.pr.headSha ?? "",
          headBranch: state.pr.headBranch,
          headRepo: state.pr.headRepo,
          baseBranch: state.pr.baseBranch,
          mergeable: state.mergeable,
        };
      },
      details: async () => {
        state.detailsCalls += 1;
        if (state.mergeOnDetails) state.pr = { ...state.pr, state: "merged" };
        const head = state.detailsHead ?? state.pr.headSha;
        return {
          diffKey: (head && state.diffKeys.get(head)) ?? null,
          ref: { number: 7, url: "https://github.com/acme/p1/pull/7", state: state.detailsState },
          title: state.pr.title,
          body: state.pr.body,
          headSha: state.detailsHead ?? state.pr.headSha,
          headBranch: state.pr.headBranch,
          checks: "pending",
          failedChecks: [],
          mergeable: "mergeable",
          additions: state.additions,
          deletions: 2,
          files: state.pr.files,
          changedFiles: state.changedFiles ?? state.pr.files.length,
          addedFiles: [],
        };
      },
      evidence: async () => ({ screenshots: false, testOutput: false }),
      headChecks: async (_p, sha) => state.checks.get(sha) ?? passing(),
      isOwn: async () => state.own,
      workflowFiles: async (_p, ref) => {
        const files = state.workflows.get(ref);
        if (!files) throw new Error(`no workflows at ${ref}`);
        return structuredClone(files);
      },
      workflowRuns: async (_p, sha) => [...(state.workflowRuns.get(sha) ?? [])],
      // As GitHub does: the run's attempt goes up and it is queued again.
      rerunFailedJobs: async (_p, id) => {
        if (state.failRerun) throw new Error("Resource not accessible by integration");
        state.reruns.push(id);
        for (const [sha, list] of state.workflowRuns) {
          state.workflowRuns.set(
            sha,
            list.map((w) =>
              w.id === id
                ? { ...w, attempt: w.attempt + 1, status: "queued", conclusion: null }
                : w,
            ),
          );
        }
      },
      postStatus: async (_p, sha, s, description) => {
        if (state.failStatus) throw new Error("GitHub is down");
        state.posted.push({ sha, state: s, description });
      },
      mergedHeads: async () => [passing()],
      commenters: async () => state.commenters,
      openPrs: () =>
        state.pr.state === "open"
          ? [{ number: 7, headSha: state.pr.headSha, sessionId: "owner" }]
          : [],
      mergedPr: async (_p, number) => state.merged.get(number) ?? null,
      hasOpenPr: async () => {
        if (state.failOpenPr) throw new Error("GitHub is down");
        return state.openPr;
      },
      outside: async () => {
        state.outsideReads += 1;
        if (state.outsideHold) await state.outsideHold;
        return structuredClone(state.outsideNext.shift() ?? state.outside);
      },
      compare: async (_p, from, to) => {
        state.compares += 1;
        if (state.compareHold) await state.compareHold;
        if (state.failCompare) throw new Error("GitHub is down");
        const prefix = `${from}...${to}:`;
        return new Map(
          [...state.patches]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, patch]) => [key.slice(prefix.length), patch]),
        );
      },
      // What a push changed; empty: unknown (as GitHub's answer for too many files).
      pushPaths: async () => state.pushPaths,
      descends: async (_p, from, to) => {
        if (state.failDescends) throw new Error("GitHub is down");
        return state.descends.has(`${from}...${to}`);
      },
      merges: () => [...state.merges],
      regressionIssues: () => state.regressionIssues.map((i) => ({ ...i })),
    },
    sessions: {
      get: (id) => state.sessions.get(id) ?? null,
      byWorkKey: (_p, key) => [...state.sessions.values()].find((s) => s.workKey === key) ?? null,
      linked: () => (state.linked ? owner : null),
      branchTip: async (session) =>
        state.tips.has(session.id) ? (state.tips.get(session.id) ?? null) : state.pr.headSha,
      fetchPrHead: async (session, number, sha) => {
        state.fetches.push({ sessionId: session.id, number, sha });
        const commit = state.prRef ?? state.pr.headSha;
        if (commit !== sha) return { commit, checkedOut: false, detail: "another head" };
        // The reviewer's branch now points at the fetched head.
        state.tips.set(session.id, sha);
        return { commit, checkedOut: true, detail: null };
      },
      isAncestor: async () => false,
      place: (id) => state.place.get(id) ?? "unknown",
      sandboxFor: () => state.sandbox,
      failure: (id) => state.failures.get(id) ?? null,
      reviewer: (_p, _author, opts) =>
        state.reviewerProvider || (opts?.retry && state.retryProvider)
          ? {
              provider: state.reviewerProvider ?? (state.retryProvider as string),
              model: null,
              crossProvider: true,
            }
          : { wait: "no review provider is available" },
      start: async (spec) => {
        if (state.failStart) throw new Error("stopping");
        const hold = state.holdStart;
        if (hold) {
          state.holdStart = null;
          await hold;
        }
        state.started.push(spec);
        const id = `${spec.kind}-${state.started.length}`;
        const prefix = spec.kind === "review" ? "harden:verify:review:" : "harden:verify:fix:";
        state.sessions.set(id, {
          id,
          projectId: spec.projectId,
          provider: spec.provider,
          model: spec.model,
          startedBy: { kind: "pm", id: "harden-verification" },
          workKey: `${prefix}${spec.runId}`,
          autonomy: spec.sandbox ? "read_only" : "auto",
          cwd: `/ws/${id}`,
          branch: `codeden/verify-${id}`,
        } as unknown as Session);
        // A new session is at work on its brief until a test says it went idle.
        state.busy.add(id);
        return id;
      },
      message: async (sessionId, text) => {
        if (state.failMessage) throw new Error("the session refused the message");
        state.messages.push({ sessionId, text });
      },
      stop: async (sessionId) => {
        state.stopped.push(sessionId);
      },
      idle: (id) => !state.busy.has(id),
      usable: (id) => state.sessions.has(id) && !state.stopped.includes(id),
      cost: () => null,
      uncommitted: async () => {
        if (state.failRunner) throw new Error("the runner isn't answering");
        return state.uncommitted;
      },
      remoteCommit: async () => {
        if (state.failRunner) throw new Error("the runner isn't answering");
        return state.baseSha;
      },
      diffToWorkingTree: async (_session, fromRef) => {
        if (state.failRunner) throw new Error("the runner isn't answering");
        state.diffs.push(fromRef);
        if (state.diffHold) await state.diffHold;
        return structuredClone(state.diff);
      },
    },
  };

  let service = new VerificationService(ports, home);
  // As if a person had switched it off long ago, unless the test is about nobody having chosen.
  if (!opts.untouched) {
    service.settings.setProject("p1", {
      ...service.settings.project("p1"),
      mode: false,
      modeChosenAt: "2026-11-01T00:00:00.000Z",
    });
  }
  const flush = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    home,
    state,
    owner,
    ports,
    get service() {
      return service;
    },
    /** Let started steps finish, take one tick, and let that finish. */
    async settle(ticks = 1) {
      await flush();
      for (let i = 0; i < ticks; i++) {
        await service.tick();
        await flush();
      }
    },
    minutes(n: number) {
      state.nowMs += n * 60_000;
    },
    /** The run's reviewer session id (the newest review session). */
    reviewer(): string {
      const spec = [...state.started].reverse().find((s) => s.kind === "review");
      if (!spec) throw new Error("no reviewer started");
      return `review-${state.started.lastIndexOf(spec) + 1}`;
    },
    /** A fresh service over the same home and ports (a restart). */
    restart() {
      service.db.close();
      service = new VerificationService(ports, home);
      return service;
    },
    close() {
      service.db.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export type VerificationEnv = ReturnType<typeof createVerificationEnv>;
