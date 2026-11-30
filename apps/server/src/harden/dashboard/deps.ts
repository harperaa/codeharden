import type {
  FactoryHeldIssue,
  FactoryNeedKind,
  GitHubIssueRef,
  GithubPr,
  GithubPrFile,
  InboxItem,
  Item,
  Project,
  ResolveInboxRequest,
  Session,
} from "@codeden/contracts";

/**
 * What the Dashboard reads and calls, as one narrow port (`docs/codeharden-dashboard.md`). The
 * real one (`services-deps.ts`) adapts the app's services; tests give a scripted one. Nothing
 * here calls GitHub except `prFiles`, which the assessor asks once per head in the background,
 * and `viewerLogin`, which the factory caches.
 */
export interface DashboardDeps {
  now(): Date;
  /** Projects that aren't archived, in the canonical order. */
  projects(): Project[];
  /** Sessions working or about to (`ACTIVE_SESSION_STATUSES`). */
  activeSessions(): Session[];
  /** A session by id, archived or not; null when it doesn't exist. */
  session(id: string): Session | null;
  /** Every open inbox item. */
  openInbox(): InboxItem[];
  /** A project's open pull requests (drafts included) from the `github_prs` projection. */
  openPrs(projectId: string): GithubPr[];
  /** What the factory knows of a project (empty for a project it never ran in). */
  factory(projectId: string): DashboardFactoryView;
  /** A transcript item (a question's text and options). */
  transcriptItem(sessionId: string, itemId: string): Item | null;
  /** The GitHub login the app uses (cached by the factory); null when unknown. */
  viewerLogin(): Promise<string | null>;
  /** A pull request's changed files at its current head (one GitHub read, cached by head). */
  prFiles(
    projectId: string,
    number: number,
  ): Promise<{ headSha: string | null; files: GithubPrFile[] }>;
  /** A one-shot answer from the utility model; null when none answered. */
  complete(job: string, system: string, prompt: string): Promise<string | null>;
  /** Whether a provider that can run one-shots is connected now. */
  modelAvailable(): boolean;
  /** Event rows for the trend, after `afterSeq`, in order (`history.ts`). */
  historyEvents(afterSeq: number, limit: number): HistoryEventRow[];
  /** The actions, each the same function the existing route calls. */
  act: DashboardActPort;
  /** The dashboard's own file under the home. */
  file: string;
  log(message: string): void;
}

/** A factory work item that waits on a person (`factoryNeed`). */
export interface FactoryNeedRecord {
  itemId: string;
  title: string;
  need: FactoryNeedKind;
  /** `factoryNeedLabel`'s words. */
  label: string;
  /** The open pull request the factory holds for it. */
  prNumber: number | null;
  issue: GitHubIssueRef | null;
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Why it stopped, failed or was escalated. */
  reason: string | null;
  /** The spec version waiting for approval (`SpecApproval.requestedAt`). */
  specVersion: string | null;
}

export interface DashboardFactoryView {
  needs: FactoryNeedRecord[];
  held: FactoryHeldIssue[];
  /** Pull request numbers a factory item is working on now (building, verifying, watching). */
  activePrs: Set<number>;
  /** Open issue numbers that carry the hold label. */
  heldIssueNumbers: Set<number>;
  /** Revert items created in the last 30 days. */
  recentReverts: number;
  /** The project's trusted authors (`FactoryLimits.trustedAuthors`). */
  trustedAuthors: string[];
  protectedPaths: string[];
}

export const EMPTY_FACTORY_VIEW: DashboardFactoryView = {
  needs: [],
  held: [],
  activePrs: new Set(),
  heldIssueNumbers: new Set(),
  recentReverts: 0,
  trustedAuthors: [],
  protectedPaths: [],
};

/** One event the trend replays, with only the fields it reads. */
export interface HistoryEventRow {
  seq: number;
  type: string;
  ts: string;
  /** `pr.*`: the pull request's project, number and state. */
  prProjectId: string | null;
  prNumber: number | null;
  prState: string | null;
  /** `github.synced`: the project and its open pull request numbers. */
  syncedProjectId: string | null;
  syncedOpen: number[] | null;
  /** `inbox.*`: the item. */
  inboxId: string | null;
  inboxKind: string | null;
  inboxStatus: string | null;
  inboxProjectId: string | null;
  inboxPriority: string | null;
  inboxNotify: string | null;
}

export interface DashboardActPort {
  /** `GithubService.mergePr` with the head pinned. */
  merge(projectId: string, number: number, sha: string): Promise<{ merged: boolean }>;
  /** `InboxService.resolve`. */
  resolveInbox(id: string, req: ResolveInboxRequest): Promise<InboxItem>;
  /** `retryRunFailed`, as `POST /api/inbox/:id/retry`. */
  retryInbox(id: string): Promise<void>;
  /** `FactoryService.retry`. */
  retryFactory(projectId: string, itemId: string): Promise<void>;
  /** `FactoryService.dismiss` by a person. */
  dismissFactory(projectId: string, itemId: string): Promise<void>;
  /** `FactoryService.decideSpec` approving that version. */
  approveSpec(projectId: string, itemId: string, version: string): Promise<void>;
  /** `GithubService.labelIssue`, removing the hold label. */
  releaseHold(projectId: string, issueNumber: number): Promise<void>;
}
