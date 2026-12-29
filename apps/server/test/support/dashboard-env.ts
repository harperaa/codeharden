import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FactoryLimits,
  type GithubIssue,
  type GithubPr,
  type GithubPrFile,
  type InboxItem,
  type Item,
  Project,
  type Session,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import {
  type DashboardDeps,
  type DashboardFactoryView,
  type DashboardSandboxView,
  EMPTY_FACTORY_VIEW,
  type HistoryEventRow,
} from "../../src/harden/dashboard/deps";
import { DashboardService } from "../../src/harden/dashboard/service";
import { sampleSession } from "../helpers";
import { removeTree } from "./remove-tree";

/**
 * A Dashboard over a scripted port (`apps/server/src/harden/dashboard/deps.ts`): projects, pull
 * requests, inbox items, factory state, transcript items and a model, all in memory, with a clock
 * the test moves. Every action is recorded instead of run. No network, no runner, no timers.
 */
export interface DashboardEnv {
  dir: string;
  file: string;
  now: Date;
  projects: Project[];
  prs: Map<string, GithubPr[]>;
  inbox: InboxItem[];
  factory: Map<string, DashboardFactoryView>;
  transcript: Map<string, Item>;
  sessions: Session[];
  files: Map<string, GithubPrFile[]>;
  viewer: string | null;
  modelAvailable: boolean;
  /** What the model answers; a function gets the prompt. */
  model: string | null | ((prompt: string) => string | null);
  prompts: string[];
  events: HistoryEventRow[];
  calls: Array<{ name: string; args: unknown[] }>;
  /** Make the next merge answer "not merged". */
  mergeRefuses: boolean;
  /** What the sandboxes hold (null: no sandboxes in this server). */
  sandboxes: DashboardSandboxView | null;
  /** The sandboxes' view throws instead of answering. */
  sandboxesThrow: boolean;
  /** The server runs with the Fake provider (the page may offer demo data); off by default. */
  fakeProvider: boolean;
  /** Projects that are a hardened fork's checkout (the sync rule reports on their PRs). */
  hardenedForks: Set<string>;
  /** Telling whether a project is a hardened fork's checkout throws. */
  hardenedForkThrows: boolean;
  /** The repository's default branch as GitHub answers it (undefined: the read fails). */
  defaultBranch: string | undefined;
  /** Pull requests whose head has a "Sync quarantine" status someone else posted. */
  quarantineForeign: Set<string>;
  /** GitHub's own count of a pull request's changed files, by `<project>:<number>`. */
  reportedFiles: Map<string, number>;
  /** How the repository lets merges land (absent: not read). */
  mergeMethod: "merge" | "squash" | "rebase" | undefined;
  /** What the sandbox Delete answers (the archive rule's outcome). */
  deleteOutcome: WorktreeCleanupOutcome;
  /** A pull request's labels, by `<project>:<number>` (null: the read fails); none by default. */
  labels: Map<string, string[] | null>;
  /**
   * The "Sync quarantine" status's text on a pull request's head, by `<project>:<number>`
   * (undefined: the read fails); no such status by default.
   */
  quarantine: Map<string, string | null | undefined>;
  /** What a re-read of a pull request (`refreshPr`) does to it; nothing by default. */
  onRefresh: ((pr: GithubPr) => void) | null;
  /** Open issues per project. */
  issues: Map<string, GithubIssue[]>;
  deps: DashboardDeps;
  service: DashboardService;
  /** A fresh service over the same port and file (a restart). */
  restart(): DashboardService;
  close(): Promise<void>;
}

export const T0 = new Date(2026, 10, 30, 10, 0, 0);

export function project(id: string, patch: Partial<Project> = {}): Project {
  return Project.parse({
    id,
    kind: "github",
    github: {
      owner: "acme",
      repo: id,
      remoteUrl: `https://github.com/acme/${id}.git`,
      defaultBranch: "main",
    },
    name: id,
    slug: id,
    path: `/tmp/${id}`,
    defaultBranch: "main",
    defaultProvider: "fake",
    defaultModel: null,
    defaultEffort: null,
    autonomy: null,
    autonomyMode: "assisted",
    visionPath: ".codeden/VISION.md",
    factoryLimits: FactoryLimits.parse({}),
    killSwitch: false,
    timezone: null,
    agentCiEnv: true,
    execution: { backend: "local" },
    pinned: false,
    sortOrder: 0,
    // Added long before the tests' days, so the trend never treats a test day as before it existed.
    createdAt: new Date(2026, 0, 1, 9, 0).toISOString(),
    updatedAt: T0.toISOString(),
    archivedAt: null,
    ...patch,
  });
}

export function pr(projectId: string, number: number, patch: Partial<GithubPr> = {}): GithubPr {
  const at = new Date(T0.getTime() - 2 * 3600_000).toISOString();
  return {
    id: `${projectId}:${number}`,
    projectId,
    number,
    title: `Change ${number}`,
    state: "open",
    url: `https://github.com/acme/${projectId}/pull/${number}`,
    author: "owner",
    headBranch: `feature/${number}`,
    baseBranch: "main",
    headSha: `${number}`.padEnd(40, "a"),
    checks: {
      state: "success",
      total: 3,
      passed: 3,
      failed: 0,
      pending: 0,
      checks: [
        { name: "lint", status: "completed", conclusion: "success", url: null },
        { name: "test", status: "completed", conclusion: "success", url: null },
        { name: "build", status: "completed", conclusion: "success", url: null },
      ],
    },
    reviewDecision: "approved",
    reviews: [
      {
        id: "r1",
        author: "lead",
        authorAssociation: "collaborator",
        state: "approved",
        body: "",
        submittedAt: at,
        url: null,
      },
    ],
    mergeable: "mergeable",
    linkedIssues: [],
    requestedReviewers: [],
    commits: [],
    sessionId: null,
    createdAt: at,
    updatedAt: at,
    mergedAt: null,
    closedAt: null,
    ...patch,
  };
}

export function inboxItem(id: string, patch: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    kind: "question",
    status: "open",
    priority: "normal",
    notify: "needs_you",
    title: `Item ${id}`,
    body: null,
    projectId: "p1",
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: T0.toISOString(),
    updatedAt: T0.toISOString(),
    resolvedAt: null,
    resolution: null,
    ...patch,
  };
}

/** A question transcript item. */
export function questionItem(
  id: string,
  question: string,
  options: string[],
  patch: object = {},
): Item {
  return {
    id,
    kind: "user_question",
    status: "in_progress",
    requestId: `req-${id}`,
    questions: [
      {
        id: `q-${id}`,
        question,
        options: options.map((label) => ({ label })),
        multiSelect: false,
        allowFreeText: true,
      },
    ],
    ...patch,
  } as unknown as Item;
}

/** An approval request transcript item: a plain command with every decision, unless patched. */
export function approvalItem(id: string, patch: object = {}): Item {
  return {
    id,
    kind: "approval_request",
    status: "in_progress",
    requestId: `req-${id}`,
    action: "command",
    title: "Run a command",
    command: "pnpm test",
    options: ["allow_once", "allow_session", "deny"],
    ...patch,
  } as unknown as Item;
}

/**
 * Give a pull request changed files (a source file and its test by default) and let the
 * background read them, as the page would see it a moment after loading.
 */
export async function withFiles(
  env: DashboardEnv,
  projectId: string,
  number: number,
  paths: string[] = ["src/a.ts", "src/a.test.ts"],
): Promise<void> {
  env.files.set(
    `${projectId}:${number}`,
    paths.map((path) => ({ path, status: "modified", additions: 5, deletions: 1 })),
  );
  await env.service.rollup();
  await env.service.assessor.drain();
}

export function session(id: string, patch: Partial<Session> = {}): Session {
  return { ...sampleSession, id, projectId: "p1", ...patch };
}

export function createDashboardEnv(): DashboardEnv {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-dashboard-"));
  const env = {
    dir,
    file: join(dir, "harden-dashboard.json"),
    now: T0,
    projects: [project("p1")],
    prs: new Map<string, GithubPr[]>(),
    inbox: [] as InboxItem[],
    factory: new Map<string, DashboardFactoryView>(),
    transcript: new Map<string, Item>(),
    sessions: [] as Session[],
    files: new Map<string, GithubPrFile[]>(),
    viewer: "owner",
    modelAvailable: true,
    model: null as DashboardEnv["model"],
    prompts: [] as string[],
    events: [] as HistoryEventRow[],
    calls: [] as DashboardEnv["calls"],
    mergeRefuses: false,
    sandboxes: null,
    sandboxesThrow: false,
    fakeProvider: false,
    hardenedForks: new Set<string>(),
    hardenedForkThrows: false,
    defaultBranch: "main",
    quarantineForeign: new Set<string>(),
    reportedFiles: new Map<string, number>(),
    mergeMethod: undefined,
    deleteOutcome: { status: "removed", message: null },
    labels: new Map<string, string[] | null>(),
    quarantine: new Map<string, string | null | undefined>(),
    onRefresh: null,
    issues: new Map<string, GithubIssue[]>(),
  } as DashboardEnv;
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      env.calls.push({ name, args });
    };
  env.deps = {
    now: () => env.now,
    projects: () => env.projects,
    activeSessions: () =>
      env.sessions.filter((s) =>
        ["created", "queued", "starting", "running", "waiting"].includes(s.status),
      ),
    session: (id) => env.sessions.find((s) => s.id === id) ?? null,
    openInbox: () => env.inbox.filter((i) => i.status === "open"),
    openPrs: (projectId) =>
      (env.prs.get(projectId) ?? []).filter((p) => p.state === "open" || p.state === "draft"),
    factory: (projectId) => env.factory.get(projectId) ?? EMPTY_FACTORY_VIEW,
    transcriptItem: (sessionId, itemId) => env.transcript.get(`${sessionId}/${itemId}`) ?? null,
    viewerLogin: async () => env.viewer,
    prFiles: async (projectId, number) => {
      env.calls.push({ name: "prFiles", args: [projectId, number] });
      const found = (env.prs.get(projectId) ?? []).find((p) => p.number === number);
      const key = `${projectId}:${number}`;
      const labels = env.labels.get(key);
      return {
        headSha: found?.headSha ?? null,
        files: env.files.get(key) ?? [],
        labels: labels === undefined ? [] : labels,
        quarantine: env.quarantine.has(key) ? env.quarantine.get(key) : null,
        ...(env.reportedFiles.has(key) ? { changedFiles: env.reportedFiles.get(key) } : {}),
        ...(env.mergeMethod ? { mergeMethod: env.mergeMethod } : {}),
        ...(env.quarantineForeign.has(key) ? { quarantineForeign: true } : {}),
        ...(env.defaultBranch ? { defaultBranch: env.defaultBranch } : {}),
      };
    },
    hardenedFork: (projectId) => {
      if (env.hardenedForkThrows) throw new Error("checkout unreadable");
      return env.hardenedForks.has(projectId);
    },
    refreshPr: async (projectId, number) => {
      env.calls.push({ name: "refreshPr", args: [projectId, number] });
      const found = (env.prs.get(projectId) ?? []).find((p) => p.number === number);
      if (found) env.onRefresh?.(found);
    },
    openIssues: (projectId) => env.issues.get(projectId) ?? [],
    complete: async (job, system, prompt) => {
      env.prompts.push(prompt);
      env.calls.push({ name: "complete", args: [job, system] });
      return typeof env.model === "function" ? env.model(prompt) : env.model;
    },
    modelAvailable: () => env.modelAvailable,
    historyEvents: (afterSeq, limit) => env.events.filter((e) => e.seq > afterSeq).slice(0, limit),
    fakeProvider: () => env.fakeProvider,
    sandboxes: async () => {
      if (env.sandboxesThrow) throw new Error("the sandboxes' records can't be read");
      return env.sandboxes;
    },
    act: {
      merge: async (projectId, number, sha, method) => {
        env.calls.push({ name: "merge", args: [projectId, number, sha, method] });
        return { merged: !env.mergeRefuses };
      },
      resolveInbox: async (id, req) => {
        env.calls.push({ name: "resolveInbox", args: [id, req] });
        return env.inbox.find((i) => i.id === id) as InboxItem;
      },
      retryInbox: record("retryInbox"),
      retryFactory: record("retryFactory"),
      dismissFactory: record("dismissFactory"),
      approveSpec: record("approveSpec"),
      releaseHold: record("releaseHold"),
      deleteSandbox: async (backend, name) => {
        env.calls.push({ name: "deleteSandbox", args: [backend, name] });
        return env.deleteOutcome;
      },
      revokeLink: record("revokeLink"),
      acknowledged: (...args) => {
        env.calls.push({ name: "acknowledged", args });
      },
    },
    file: env.file,
    log: () => {},
  };
  const make = () => new DashboardService(env.deps, { schedule: () => {} });
  env.service = make();
  env.restart = () => {
    env.service = make();
    return env.service;
  };
  env.close = () => removeTree(dir);
  return env;
}

/** A factory view with these fields set. */
export function factoryView(patch: Partial<DashboardFactoryView>): DashboardFactoryView {
  return { ...EMPTY_FACTORY_VIEW, activePrs: new Set(), heldIssueNumbers: new Set(), ...patch };
}

/** A JSON reply as the model would write it. */
export function modelReply(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    summary: "It fixes the race in token refresh. Checks pass and it is approved.",
    objective: "Fix the race.",
    impact: "Sign-in stays up.",
    risk: "Low.",
    confidence: "High.",
    concerns: "None.",
    confidenceDelta: 0,
    riskDelta: 0,
    reasons: "Nothing in the facts moves it.",
    ...patch,
  });
}
