import type {
  DashboardMergeAckId,
  DashboardMergeMethod,
  FactoryHeldIssue,
  FactoryNeedKind,
  GitHubIssueRef,
  GithubIssue,
  GithubPr,
  GithubPrFile,
  HardenBackendSpend,
  HardenPublicLinkInfo,
  HardenSecurityHold,
  InboxItem,
  Item,
  Project,
  ResolveInboxRequest,
  Session,
  WorktreeCleanupOutcome,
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
  /**
   * Whether CI passed on a pull request's head, as last answered (`harden/ci-answers.ts`, the
   * Verification page's answer too); null while it isn't known, which blocks a merge. Optional,
   * so scripted ports may leave it out: the counts alone then decide.
   */
  ciPassed?(pr: GithubPr): boolean | null;
  /** What the factory knows of a project (empty for a project it never ran in). */
  factory(projectId: string): DashboardFactoryView;
  /** A transcript item (a question's text and options). */
  transcriptItem(sessionId: string, itemId: string): Item | null;
  /** The GitHub login the app uses (cached by the factory); null when unknown. */
  viewerLogin(): Promise<string | null>;
  /**
   * A pull request's changed files at its current head (one GitHub read, cached by head), its
   * labels (null when they couldn't be read) and the "Sync quarantine" status's text on that head
   * as the sync rule's workflow wrote it, by the GitHub Actions app (null when it has none;
   * undefined when it couldn't be read).
   */
  prFiles(
    projectId: string,
    number: number,
  ): Promise<{
    headSha: string | null;
    files: GithubPrFile[];
    labels: string[] | null;
    quarantine: string | null | undefined;
    /**
     * The head has a "Sync quarantine" status that someone other than the GitHub Actions app
     * posted: not the sync rule's, so not believed.
     */
    quarantineForeign?: boolean;
    /** GitHub's own count of changed files at that head. */
    changedFiles?: number;
    /** How the repository lets a merge land, merge commit preferred; absent when unread. */
    mergeMethod?: DashboardMergeMethod;
    /**
     * The repository's default branch as GitHub answers it (the hardened fork's working branch,
     * which the sync rule reports on); absent when it couldn't be read.
     */
    defaultBranch?: string;
  }>;
  /**
   * Whether the project is a hardened fork's checkout (`isHardenedForkCheckout`), where the sync
   * rule reports on every pull request into the working branch. May throw; the Dashboard then
   * treats it as one (fail closed).
   */
  hardenedFork(projectId: string): boolean;
  /**
   * Read one pull request from GitHub again into the projection (`GithubService.getPrStatus`):
   * asking is what makes GitHub work out whether it merges cleanly.
   */
  refreshPr(projectId: string, number: number): Promise<void>;
  /** A project's open issues from the `github_issues` projection (no GitHub call). */
  openIssues(projectId: string): GithubIssue[];
  /** A one-shot answer from the utility model; null when none answered. */
  complete(job: string, system: string, prompt: string): Promise<string | null>;
  /** Whether a provider that can run one-shots is connected now. */
  modelAvailable(): boolean;
  /** Event rows for the trend, after `afterSeq`, in order (`history.ts`). */
  historyEvents(afterSeq: number, limit: number): HistoryEventRow[];
  /**
   * What the cloud sandboxes hold for a person (security holds, sandboxes whose stop failed);
   * null when sandboxes aren't running in this server.
   */
  sandboxes(): Promise<DashboardSandboxView | null>;
  /**
   * Whether the server runs with the scripted Fake provider (`enableFakeProvider`: development,
   * tests and the Dev preview, never a normal install). The page offers demo data only then.
   */
  fakeProvider(): boolean;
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

/** A cloud sandbox that must stop until its stop is confirmed (`MustStopBook`). */
export interface DashboardMustStopSandbox {
  backend: string;
  name: string;
  /** Why it must stop (names only, never a credential). */
  reason: string;
  since: string;
  attempts: number;
  /** The last stop's error; null while no stop has failed. */
  lastError: string | null;
  /** The session and project its runner record names, when it names them. */
  sessionId: string | null;
  projectId: string | null;
}

/** A cloud sandbox kept by the archive rule (`keptByArchiveRule`), from its runner record. */
export interface DashboardKeptSandbox {
  backend: string;
  name: string;
  sessionId: string | null;
  projectId: string | null;
  /** The session's title, when it still exists. */
  sessionTitle: string | null;
  /** Its session is archived, continues elsewhere (a finished handoff), or is gone. */
  why: "archived" | "handed_off" | "gone";
  since: string;
}

/** What the sandboxes hold for a person, read from their own records (`harden/sandboxes/`). */
export interface DashboardSandboxView {
  holds: HardenSecurityHold[];
  /** The holds record (or the ref checks' record) can't be read: every sandbox session is held. */
  holdsUnreadable: boolean;
  /**
   * The sandboxes' own rule for one session (`SecurityHolds.refusal`): held, held because the
   * records can't be read and it runs (or can't be told not to run) in a cloud sandbox, or not.
   * Without it: held when listed, and every session counts as held while `holdsUnreadable`.
   */
  holdState?(sessionId: string): "held" | "unreadable" | null;
  mustStop: DashboardMustStopSandbox[];
  /** The record of sandboxes that must stop can't be read: a person repairs it on this computer. */
  mustStopUnreadable: boolean;
  kept: DashboardKeptSandbox[];
  /** Switched-on backends whose cap is reached or whose month can't be counted (`SpendingCaps`). */
  spending: Array<{ label: string; spend: HardenBackendSpend }>;
  /** Public preview links still open (`PublicLinks.list`; never the URL). */
  links: HardenPublicLinkInfo[];
}

/** One event the trend replays, with only the fields it reads. */
export interface HistoryEventRow {
  seq: number;
  type: string;
  ts: string;
  /** `pr.*`: the pull request's project, number and state. */
  prProjectId: string | null;
  prNumber: number | null;
  prState: string | null;
  /** `github.synced`: the project, its open pull request numbers and open issue numbers. */
  syncedProjectId: string | null;
  syncedOpen: number[] | null;
  syncedIssuesOpen?: number[] | null;
  /** `issue.*`: the issue's project, number and state. */
  issueProjectId?: string | null;
  issueNumber?: number | null;
  issueState?: string | null;
  /** `inbox.*`: the item. */
  inboxId: string | null;
  inboxKind: string | null;
  inboxStatus: string | null;
  inboxProjectId: string | null;
  inboxPriority: string | null;
  inboxNotify: string | null;
}

export interface DashboardActPort {
  /** `GithubService.mergePr` with the head pinned, landing the way the repository lands them. */
  merge(
    projectId: string,
    number: number,
    sha: string,
    method: DashboardMergeMethod,
  ): Promise<{ merged: boolean }>;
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
  /** The Sandboxes page's Delete (`SandboxesPageLive.remove`), never forced. */
  deleteSandbox(backend: string, name: string): Promise<WorktreeCleanupOutcome>;
  /** The public link's Revoke (`PublicLinks.revoke`). */
  revokeLink(sessionId: string, remote: boolean): Promise<void>;
  /**
   * After a merge with acknowledgements: verification records them when it knows the pull
   * request (`recordAcknowledged`). Optional, so scripted ports may leave it out.
   */
  acknowledged?(projectId: string, number: number, head: string, ids: DashboardMergeAckId[]): void;
}
