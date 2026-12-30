import type {
  DiffFileStat,
  FactoryTuning,
  MergeCheck,
  Project,
  ProtectedAreas,
  ReasoningEffort,
  Session,
  VerificationLocalJobResult,
  VerificationLocalTestKind,
  VerificationOutsideSource,
} from "@codeden/contracts";
import type { Commenter, FactoryPr, PrEvidence } from "../../services/factory/github-port";
import type { DependencyBlob } from "./audit-head";
import type { HeadChecks } from "./ci";
import type { WorkflowFile } from "./ci-filters";
import type { RequiredCheck } from "./ci-list";
import type { WorkflowReader } from "./ci-reader";
import type { HeadWorkflowRun } from "./ci-rerun";
import type { IntakeSource } from "./intake";
import type { PrFacts } from "./rules";
import type { TrackPort } from "./track/ports";

/**
 * What the verification service needs from the rest of the app
 * (`docs/codeharden-verification-design.md` §3.1), as ports so its tests run against a scripted
 * GitHub and scripted sessions (the factory test env's pattern). `services-ports.ts` implements
 * them over the app's services, reaching the factory through `s.factory.ctx` without changing it.
 */

/** One local test job (phase 4b): the confirmed command of `kind`, on exactly `headSha`. */
export interface LocalJobSpec {
  projectId: string;
  /** The review session whose sandbox runs it; null: this computer. */
  sessionId: string | null;
  headSha: string;
  kind: VerificationLocalTestKind;
  command: string;
  files: string[];
  timeoutMs: number;
}

/** A pull request's files and size, plus the files it adds (`changeClass`'s "no new file"). */
export interface VerifyPr extends FactoryPr {
  addedFiles: string[];
}

/** Everything `qualifies` and the sync test read about one pull request, from GitHub now. */
export interface PrRead extends PrFacts {
  /** The rule's "Sync quarantine" status text on the head; null when there is none. */
  quarantine: string | null;
}

export interface VerificationGithub {
  isGithubProject(projectId: string): boolean;
  /** `owner/repo` and the default branch. */
  repo(projectId: string): { fullName: string; defaultBranch: string };
  viewerLogin(): Promise<string | null>;
  read(projectId: string, number: number): Promise<PrRead>;
  /**
   * The pull request's head and whether it merges cleanly into its base, read from GitHub now
   * (phase 4b, after a merge): `unknown` while GitHub is still computing it.
   */
  mergeability(projectId: string, number: number): Promise<PrMergeability>;
  details(projectId: string, number: number): Promise<VerifyPr>;
  evidence(projectId: string, number: number): Promise<PrEvidence>;
  headChecks(projectId: string, sha: string): Promise<HeadChecks>;
  /**
   * Every workflow file (`.github/workflows/*.yml`, `*.yaml`) at a ref, as text, for the CI
   * checks' path and branch filters (`ci-filters.ts`). Throws when GitHub couldn't list or read
   * them all. Absent: no filter is read, and every listed check stays required.
   */
  workflowFiles?(projectId: string, ref: string): Promise<WorkflowFile[]>;
  /**
   * Whether the pull request's head is in this repository and its author is trusted: only then
   * are the workflow files at its head read.
   */
  isOwn(projectId: string, number: number): Promise<boolean>;
  /**
   * GitHub Actions workflow runs on the head, with their attempt (phase 4b, `ci-rerun.ts`).
   * Absent: CI's failures are never re-run.
   */
  workflowRuns?(projectId: string, sha: string): Promise<HeadWorkflowRun[]>;
  /** GitHub's "re-run failed jobs" for one workflow run (never a change to the workflow). */
  rerunFailedJobs?(projectId: string, workflowRunId: number): Promise<void>;
  /** Post the `CodeHarden verification` commit status on a head. */
  postStatus(
    projectId: string,
    sha: string,
    state: "pending" | "success" | "failure" | "error",
    description: string,
  ): Promise<void>;
  /** Check runs on the heads of the most recently merged pull requests (`ciChecks`' fill). */
  mergedHeads(projectId: string, limit: number): Promise<HeadChecks[]>;
  /**
   * The status checks the default branch requires (classic branch protection and rulesets);
   * empty when it requires none. Throws when GitHub couldn't say. Absent: never read, as a
   * failed read.
   */
  requiredChecks?(projectId: string): Promise<RequiredCheck[]>;
  /** Everyone who commented on or reviewed the pull request. */
  commenters(projectId: string, number: number): Promise<Commenter[]>;
  /** Open pull requests as last synced (no API call): number, head and linked session. */
  openPrs(
    projectId: string,
  ): Array<{ number: number; headSha: string | null; sessionId: string | null }>;
  /**
   * A merged pull request's title, description, merge commit, the branch it merged into and its
   * head; null when it isn't merged.
   */
  mergedPr(projectId: string, number: number): Promise<MergedPr | null>;
  /**
   * Whether the branch has an open pull request: the lookup `createPullRequest` makes to choose
   * between opening and updating (`pulls.list` with `head: <owner>:<branch>`, `state: open`).
   */
  hasOpenPr(projectId: string, branch: string): Promise<boolean>;
  /**
   * What outside review tools said on the pull request (§3.3, "Findings"): its review comments
   * with their thread's resolution, and the code scanning alerts for its ref (none when code
   * scanning is off). Each source is read on its own: one that fails is named in `unread`, and
   * the other is still returned. Phase 2b.
   */
  outside(projectId: string, number: number): Promise<OutsideRead>;
  /**
   * The compare `from...to` (one request): each file's patch by its path, null for a file GitHub
   * gives no patch for. A file not in the map isn't in the compare.
   */
  compare(projectId: string, from: string, to: string): Promise<Map<string, string | null>>;
  /**
   * Whether `to` descends from `from` (GitHub's compare `from...to` says `ahead` or
   * `identical`): a delta review may then cover only the commits between them. Phase 4.
   */
  descends(projectId: string, from: string, to: string): Promise<boolean>;
  /**
   * The paths a push changed (the compare `from...to`, names only), for "CI on docs-only pushes"
   * (phase 3b). Absent: a run's `pushDocsOnly` stays null.
   */
  pushPaths?(projectId: string, from: string, to: string): Promise<string[]>;
  /** Merged pull requests as last synced (no API call), with when they merged. Phase 3. */
  merges(projectId: string): Array<{ number: number; mergedAt: string }>;
  /**
   * Open issues labelled `regression`, as last synced (no API call): their author and the text
   * that may name the pull request they are about. Phase 3.
   */
  regressionIssues(
    projectId: string,
  ): Array<{ number: number; author: string | null; title: string; body: string }>;
}

/** An outside tool's review comment on a line of the pull request. */
export interface OutsideComment {
  author: string;
  path: string | null;
  startLine: number | null;
  line: number | null;
  /** The commit it was made on. */
  commit: string | null;
  url: string;
  text: string;
  resolved: boolean;
}

/** A code scanning alert for the pull request's ref. */
export interface OutsideAlert {
  tool: string;
  ruleId: string | null;
  tags: string[];
  /** The rule's `security_severity_level` (`low` … `critical`); null when it has none. */
  severity: string | null;
  state: "open" | "fixed" | "dismissed";
  dismissedReason: string | null;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  commit: string | null;
  url: string;
  text: string;
}

export interface OutsideRead {
  /** Empty when the review threads couldn't be read (see `unread`). */
  comments: OutsideComment[];
  /** Empty when the code scanning alerts couldn't be read (see `unread`). */
  alerts: OutsideAlert[];
  /** The sources that couldn't be read, with GitHub's error: never taken for "nothing there". */
  unread: Array<{ source: VerificationOutsideSource; error: string }>;
}

export interface PrMergeability {
  state: "open" | "closed" | "merged";
  headSha: string;
  headBranch: string;
  /** `owner/repo` of the head's repository; null when GitHub didn't say (a deleted fork). */
  headRepo: string | null;
  /** The branch it merges into. */
  baseBranch: string;
  mergeable: "mergeable" | "conflicting" | "unknown";
}

export interface MergedPr {
  title: string;
  body: string;
  mergeSha: string;
  baseBranch: string;
  headSha: string;
}

/** A session verification starts: its reviewer or its fixer. */
export interface StartSpec {
  projectId: string;
  kind: "review" | "fix";
  runId: string;
  prNumber: number;
  headBranch: string;
  /**
   * Where its checkout starts: a reviewer's is the run's exact head commit (git refuses one it
   * can't find, so a reviewer never reads other code), except a fork's head, which the base
   * repository's branches don't hold: that reviewer starts on `origin/<base branch>`, idle, and
   * is moved onto the head with `fetchPrHead` before any brief; a fixer's is `origin/<head branch>`.
   */
  baseRef: string;
  provider: string;
  model: string | null;
  /** A reviewer's reasoning effort for its change class (phase 4b); absent or null: the default. */
  effort?: ReasoningEffort | null;
  title: string;
  /** The first message; null starts the session idle (an outside reviewer waits for its place). */
  brief: string | null;
  /** An outside pull request's reviewer: read-only, in this sandbox backend. */
  sandbox: string | null;
}

export interface VerificationSessions {
  get(id: string): Session | null;
  /** The project's newest session with this work key (a run's reviewer after a restart). */
  byWorkKey(projectId: string, workKey: string): Session | null;
  /** The session the GitHub sync linked to the pull request (`Session.pr`, then its branch). */
  linked(projectId: string, number: number, headBranch: string): Session | null;
  /**
   * The session's own branch tip in its own checkout (its worktree, or a sandbox clone's folder),
   * as its runner reports it; null when it can't be read (yet).
   */
  branchTip(session: Session): Promise<string | null>;
  /**
   * A fork's pull request head, in a sandboxed reviewer's clone: its runner fetches the base
   * repository's `refs/pull/<number>/head` and moves the reviewer's branch onto it only when it
   * is `sha` (`harden.git.fetchPr`). `commit` is what the ref read as; null when not fetched.
   */
  fetchPrHead(
    session: Session,
    number: number,
    sha: string,
  ): Promise<{ commit: string | null; checkedOut: boolean; detail: string | null }>;
  /** On this computer: whether `sha` is an ancestor of `tip` in the project's repository. */
  isAncestor(session: Session, sha: string, tip: string): Promise<boolean>;
  /** Where the session runs, from the fork's placement record: a sandbox, here, or unknown. */
  place(sessionId: string): "sandbox" | "local" | "unknown";
  /** The sandbox backend an outside reviewer may use in this project; null when none is set up. */
  sandboxFor(projectId: string): string | null;
  /**
   * `pickReviewer` over the providers available now (detected again when that is old). `retry`:
   * the run has waited a while, so a provider only skipped after an earlier failure counts too.
   */
  reviewer(
    projectId: string,
    author: { provider: string | null; model: string | null },
    opts?: { retry?: boolean },
  ): { provider: string; model: string | null; crossProvider: boolean } | { wait: string };
  /** The new session's id; a start queued behind a sandbox's limit is accepted work too. */
  start(spec: StartSpec): Promise<string>;
  /** Queue a message (it waits while a turn runs). */
  message(sessionId: string, text: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  /** Not working, nothing queued for it. */
  idle(sessionId: string): boolean;
  /** Why the session's last turn failed, while it stands failed; null otherwise. */
  failure(sessionId: string): string | null;
  /** Exists, isn't archived, and its provider can take work now. */
  usable(sessionId: string): boolean;
  /** Model cost of these sessions so far (USD); null when unknown. */
  cost(sessionIds: readonly string[]): number | null;
  /** Preflight, through the session's own runner: how many files `git.status` lists as changed. */
  uncommitted(session: Session): Promise<number>;
  /** Preflight: the commit a remote branch (`origin/<base>`) is at in its checkout; null: none. */
  remoteCommit(session: Session, ref: string): Promise<string | null>;
  /**
   * Preflight: `git.diff` from `fromRef` to the working tree, untracked files included (no
   * `toRef`): exactly what `create_pull_request` would commit and push.
   */
  diffToWorkingTree(
    session: Session,
    fromRef: string,
  ): Promise<{ diff: string; files: DiffFileStat[] }>;
}

export interface VerificationPorts {
  now(): Date;
  projects(): Project[];
  github: VerificationGithub;
  sessions: VerificationSessions;
  /** Reads workflow files on a thread of its own, within a time limit. */
  workflows: WorkflowReader;
  /**
   * Upstream's event log, read only, for the factory intake (phase 3b): events after a `seq`,
   * oldest first. Absent: no intake (the factory's history isn't recorded).
   */
  events?: IntakeSource;
  /** The factory item for this pull request, if one owns it, with its current checks. */
  factoryItem(
    projectId: string,
    number: number,
  ): { title: string; stage: string; checks: MergeCheck[] } | null;
  /** The project's factory tuning (`maxFixAttempts`, `requireCi`, the audit, the reviewer). */
  tuning(projectId: string): FactoryTuning;
  /** The protected areas the project's vision names. */
  areas(projectId: string): ProtectedAreas;
  /** The factory's CI start grace (`FactoryContext.ciGraceMs`). */
  ciGraceMs: number;
  /**
   * Run the project's audit command on exactly this head, in a checkout of its own made for the
   * audit and removed after it (never a session's working tree); `skipped` with the reason when
   * that checkout can't be made on this computer.
   */
  auditHead(
    command: string,
    projectId: string,
    sha: string,
  ): Promise<{ ok: boolean; detail: string } | { skipped: string }>;
  /**
   * The head's dependency files and their blob ids (audit reuse's input key, phase 4b), read from
   * the repository on this computer; null when that can't be read (nothing is reused then).
   */
  dependencyBlobs(projectId: string, sha: string): Promise<DependencyBlob[] | null>;
  /**
   * Before a reviewer's brief (#230): fetch the base branch and the head into the project's
   * repository on this computer and name the exact commits to diff (`harden/review-base.ts`).
   * Null when they can't be had (the brief then names the branch); a failed fetch is logged and
   * never blocks the review. Absent: briefs name the branch.
   */
  reviewBase?(
    projectId: string,
    pr: { baseBranch: string; headBranch: string | null; headSha: string },
  ): Promise<import("../review-base").ReviewBase | null>;
  /**
   * One local test job (phase 4b) on exactly `spec.headSha`, in a checkout of its own: on this
   * computer when `spec.sessionId` is null, otherwise through that session's own runner in its
   * sandbox (`harden.verify.*`). The command is the stored, confirmed one. `gone` when the
   * sandbox's runner no longer knows the job (it restarted, or the sandbox stopped). `signal`
   * ends the job.
   */
  localTests(
    spec: LocalJobSpec,
    signal: AbortSignal,
  ): Promise<VerificationLocalJobResult | { gone: string }>;
  /** Raise or refresh an inbox item for a person. */
  inbox(item: {
    id: string;
    projectId: string;
    title: string;
    body: string;
    prNumber: number;
  }): void;
  /**
   * An inbox message about the project that asks nothing (the mode is on by default). Absent: none
   * is sent, and it stays owed.
   */
  message?(item: { id: string; projectId: string; title: string; body: string }): void;
  /** GitHub and npm as the page follows them (`track/`). Absent: nothing is followed. */
  track?: TrackPort;
  /** Resolve an open inbox item (nothing when it isn't open or doesn't exist). */
  closeInbox(id: string, note: string): void;
  /** Whether an inbox item is open now. Absent: the sweep of closed pull requests doesn't run. */
  inboxOpen?(id: string): boolean;
  /** Whether an inbox item was ever raised, open or not. Absent: no item is raised once only. */
  inboxRaised?(id: string): boolean;
  /**
   * One message to the project's PM session (queued while it is in a turn). Resolves `true` once
   * it was handed to a session, `false` when there is none to tell (nothing was sent): a caller
   * that records who was told must not count `false` as told.
   */
  tellPm(projectId: string, text: string, sessionId?: string): Promise<boolean>;
  log(message: string): void;
}
