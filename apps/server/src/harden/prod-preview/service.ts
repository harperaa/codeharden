import { join } from "node:path";
import {
  HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
  PROD_PREVIEW_COMMANDS,
  PROD_PREVIEW_COPY_UNAVAILABLE,
  PROD_PREVIEW_MAX,
  PROD_PREVIEW_PORTS,
  type ProdPreviewList,
  type ProdPreviewPlan,
  type ProdPreviewSettings,
  type ProdPreviewState,
  type Project,
  type Session,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import { conflict, forbidden, notFound } from "../../services/errors";
import { isHardenWorkspace } from "../../services/harden/checkout";
import {
  baseRepositoryFor,
  type ConfirmedRepositories,
  confirmRepositoryRequest,
} from "./base-repository";
import { commitRefusal, type MigrationEntry, migrationsAtCommit } from "./commit-facts";
import { keptDbKind, keptMigrations } from "./compat";
import {
  CREDENTIALS_OPTION_REQUEST,
  credentialsStartRequest,
  type LocalConfirm,
  NO_LOCAL_CONFIRM,
} from "./confirm";
import {
  credentialsStartRefusal,
  type IssueTrust,
  isPreviewInstance,
  startRefusal,
} from "./eligibility";
import { type GitFacts, gitFacts } from "./git-facts";
import { gitSupport } from "./git-version";
import {
  dataDir,
  previewRootRefusal,
  prodPreviewHome,
  prodPreviewHomeRefusal,
  readHomeNote,
  removeHome,
} from "./home";
import { openIsolatedGit } from "./isolated-git";
import { type MakeRunDeps, makeRun } from "./make-run";
import { planOptions } from "./plan";
import { recordCredentialsStart } from "./record";
import type { ProdPreviewRun } from "./run";
import type { ProdPreviewSettingsStore } from "./settings";

export interface ProdPreviewDeps extends MakeRunDeps {
  /** Whether the credentials option is offered at all (off by default). */
  settings: Pick<ProdPreviewSettingsStore, "get" | "set">;
  /**
   * The dialog on this computer's screen that switching the credentials option on and every start
   * with credentials must be allowed in (`confirm.ts`); null where there is none.
   */
  confirm: LocalConfirm | null;
  session: (id: string) => Session | undefined;
  project: (id: string) => Project | undefined;
  sandboxed: (sessionId: string) => boolean;
  issueTrust: (project: Project, number: number) => Promise<IssueTrust>;
  record: Parameters<typeof recordCredentialsStart>[0];
  /** This app's secret store is the OS keychain. */
  keychain: () => boolean;
  portFree: (port: number) => Promise<boolean>;
  platform: NodeJS.Platform;
  /** What a crash of this app left behind, looked at before the first start (`leftovers.ts`). */
  sweep?: () => Promise<unknown>;
  /** The app's own GitHub sign-in, for reading a private repository's base; null without one. */
  githubToken: () => Promise<string | null>;
  /** The project as first recorded with a GitHub repository (the event log), or null. */
  firstRecord: (projectId: string) => Project | null;
  /** The repositories a person confirmed on this computer after a project's record changed. */
  repositories: Pick<ConfirmedRepositories, "confirmed" | "confirm">;
  /**
   * Test seam only: whether a copy of your setup may be made. The app never passes it; it is
   * `HARDEN_PROD_PREVIEW_COPY_AVAILABLE`, fixed in code.
   */
  copyAvailable?: boolean;
}

/**
 * The most checks (a dialog's or a start's git) running at once; more wait their turn. Each has
 * its own scratch repository and a few git processes.
 */
const MAX_CHECKS = 2;

/** The facts a start decides on, read before the start waits its turn. */
type Facts = Awaited<ReturnType<ProdPreviewService["facts"]>>;

/**
 * Prod previews of this app's sessions (`docs/codeharden-prod-preview.md`). One per session, at
 * most `PROD_PREVIEW_MAX` at once. Starting is for this computer only; another device sees the
 * state and the log and can stop one. Starts and stops run one at a time, so a session never
 * gets two previews, two previews never get one port, and a stop never removes the home of a
 * preview started after it.
 */
export class ProdPreviewService {
  private readonly runs = new Map<string, ProdPreviewRun>();
  private queue: Promise<unknown> = Promise.resolve();
  /** The checks of starts still under way, by session: a stop of that session ends them. */
  private readonly checking = new Map<string, Set<AbortController>>();
  /** Aborted when the app quits: every check under way ends. */
  private readonly closing = new AbortController();
  /** Checks running now, and those waiting for a slot (`MAX_CHECKS`). */
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  /** The sweep of leftovers; no start before it has finished. */
  private readonly ready: Promise<unknown>;

  constructor(private readonly deps: ProdPreviewDeps) {
    this.ready = (deps.sweep?.() ?? Promise.resolve()).catch(() => undefined);
  }

  /** Run `work` after every start and stop before it has finished. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private previewDir(sessionId: string): string {
    return prodPreviewHome(this.deps.appHome, sessionId);
  }

  /** Previews of other sessions that hold a slot: building, starting, running or stopping. */
  private othersActive(sessionId: string): number {
    return [...this.runs.entries()].filter(
      ([id, run]) => id !== sessionId && (run.active || run.status === "stopping"),
    ).length;
  }

  private refusal(sessionId: string, remote: boolean): string | null {
    return startRefusal({
      remote,
      platform: this.deps.platform,
      previewInstance: isPreviewInstance(this.deps.env),
      session: this.deps.session(sessionId),
      sandboxed: this.deps.sandboxed(sessionId),
      othersActive: this.othersActive(sessionId),
    });
  }

  /** An agent session on a checkout of this app's own repository (its worktree, or its project). */
  private offered(session: Session): boolean {
    if (session.role !== "agent") return false;
    if (session.worktreePath && isHardenWorkspace(session.worktreePath)) return true;
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    return project ? isHardenWorkspace(project.path) : false;
  }

  state(sessionId: string, remote: boolean): ProdPreviewState {
    const session = this.deps.session(sessionId);
    if (!session) throw notFound("No such session");
    const run = this.runs.get(sessionId);
    const live = run && run.status !== "off" ? run : undefined;
    const kept = live?.active ? null : readHomeNote(this.previewDir(sessionId));
    return {
      sessionId,
      projectId: session.projectId ?? null,
      status: live?.status ?? "off",
      steps: live?.steps ?? [],
      homeMode: live?.spec.homeMode ?? null,
      credentials: live?.spec.credentials ?? false,
      port: live ? live.spec.port : null,
      url: live?.url ?? null,
      version: live?.version ?? null,
      branch: live?.spec.branch ?? null,
      head: live?.spec.head ?? null,
      startedAt: live ? new Date(live.startedAt).toISOString() : null,
      message: live?.message ?? null,
      logTail: live && (live.status === "failed" || live.status === "stopped") ? live.tail() : [],
      keptHome: kept
        ? { path: dataDir(this.previewDir(sessionId)), mode: kept.mode, at: kept.at }
        : null,
      offered: Boolean(live) || this.offered(session),
      unavailable: live?.active ? null : this.refusal(sessionId, remote),
      remote,
    };
  }

  list(remote: boolean): ProdPreviewList {
    const previews = [...this.runs.keys()]
      .filter((id) => this.deps.session(id))
      .map((id) => this.state(id, remote))
      .filter((s) => s.status !== "off");
    return { previews, max: PROD_PREVIEW_MAX, remote };
  }

  log(sessionId: string): string[] {
    return this.runs.get(sessionId)?.log() ?? [];
  }

  /**
   * What the dialog shows and a start decides on: the head commit and what it changes from the
   * base commit (`pinnedBase` at a start: the one the dialog showed), and the facts of that commit
   * itself (the marker, the migrations), never of the worktree as it is.
   */
  private async facts(
    session: Session,
    pinnedBase: string | null = null,
    signal: AbortSignal | undefined = undefined,
  ) {
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    const repo = session.worktreePath ?? "";
    const { recorded, shown, first, repositoryChanged } = baseRepositoryFor(
      project,
      project ? this.deps.firstRecord(project.id) : null,
      project ? this.deps.repositories.confirmed(project.id) : null,
    );
    const token = recorded ? await this.deps.githubToken().catch(() => null) : null;
    const isolated = await openIsolatedGit({
      exec: this.deps.exec,
      appHome: this.deps.appHome,
      token,
      signal,
    });
    let git: GitFacts;
    let commit: string | null;
    let branchMigrations: MigrationEntry[] | null;
    try {
      git = await gitFacts(isolated, repo, recorded, pinnedBase);
      commit = git.head
        ? await commitRefusal(isolated.scratch, git.head)
        : git.headNotCommit
          ? "The session's HEAD names something other than a commit (a tag, say), so there is no commit to build."
          : "The session's head commit couldn't be read.";
      branchMigrations = git.head ? await migrationsAtCommit(isolated.scratch, git.head) : null;
    } finally {
      isolated.dispose();
    }
    if (repositoryChanged) git = { ...git, baseRepository: shown };
    let issue: IssueTrust | null = null;
    if (session.issue && project) {
      issue = await this.deps.issueTrust(project, session.issue.number).catch(() => null);
    }
    const previewDir = this.previewDir(session.id);
    const kept = previewRootRefusal(this.deps.appHome) ? null : readHomeNote(previewDir);
    // A kept home's database was written by that preview's own code: read in a worker, with a time
    // limit, and only when it is a plain file; never on this thread.
    const keptDb = join(dataDir(previewDir), "codeden.db");
    const keptApplied =
      !kept || keptDbKind(keptDb) === "absent" ? ("absent" as const) : await keptMigrations(keptDb);
    const options = planOptions({
      appHome: this.deps.appHome,
      previewDir,
      session,
      project,
      git,
      branchMigrations,
      kept,
      keptApplied,
      issue,
      keychain: this.deps.keychain(),
      credentialsOption: this.deps.settings.get().credentialsOption,
      localConfirm: this.deps.confirm !== null,
      repositoryChanged,
      copyAvailable: this.copyAvailable,
    });
    return { project, git, options, previewDir, commit, recorded, repositoryChanged, first };
  }

  /** Whether a copy of your setup may be made: off in this version (a test may say otherwise). */
  private get copyAvailable(): boolean {
    return this.deps.copyAvailable ?? HARDEN_PROD_PREVIEW_COPY_AVAILABLE;
  }

  /**
   * A start with a copy of your setup, with your credentials, or on a home kept from a copy, while
   * the copy isn't available: refused before anything is read, copied or asked.
   */
  private copyRefusal(sessionId: string, req: StartProdPreviewRequest): string | null {
    if (this.copyAvailable) return null;
    const fromCopy =
      req.homeMode === "kept" && readHomeNote(this.previewDir(sessionId))?.mode === "copy";
    return req.homeMode === "copy" || req.credentials || fromCopy
      ? PROD_PREVIEW_COPY_UNAVAILABLE
      : null;
  }

  /**
   * A person confirms, on this computer and in the dialog on its screen, that the project's new
   * repository is the one its prod previews count changes from.
   */
  async confirmRepository(projectId: string, remote: boolean): Promise<void> {
    if (remote) {
      throw forbidden("This is confirmed on the computer running the app.", "this_computer_only");
    }
    const project = this.deps.project(projectId);
    if (!project) throw notFound("No such project");
    const base = baseRepositoryFor(
      project,
      this.deps.firstRecord(project.id),
      this.deps.repositories.confirmed(project.id),
    );
    if (!base.repositoryChanged || !base.shown) return;
    if (!this.deps.confirm) {
      throw conflict(
        "A new repository is confirmed in a dialog on this computer's screen, which the app can show only on macOS.",
        "prod_preview_no_confirm",
      );
    }
    const ask = confirmRepositoryRequest(project.name, base.shown, base.first);
    if (!(await this.deps.confirm(ask))) {
      throw forbidden(
        "Not confirmed: it wasn't allowed in the dialog on this computer's screen.",
        "prod_preview_not_confirmed",
      );
    }
    this.deps.repositories.confirm(project.id, base.shown);
  }

  /** A free port of the range, none another preview holds (a stopping one included). */
  private async port(): Promise<number | null> {
    const taken = new Set(
      [...this.runs.values()]
        .filter((r) => r.active || r.status === "stopping")
        .map((r) => r.spec.port),
    );
    for (let port = PROD_PREVIEW_PORTS.from; port <= PROD_PREVIEW_PORTS.to; port++) {
      if (!taken.has(port) && (await this.deps.portFree(port))) return port;
    }
    return null;
  }

  /**
   * What the dialog shows. Who may have a preview here (this computer, the platform, a session of
   * its own on this computer) is decided first, before any git runs; the checks then run under
   * `signal` (the dialog's request: dropped, they end) and the service's own (the app quitting).
   */
  async plan(sessionId: string, remote: boolean, signal?: AbortSignal): Promise<ProdPreviewPlan> {
    const session = this.deps.session(sessionId);
    if (!session) throw notFound("No such session");
    const early =
      this.refusal(sessionId, remote) ??
      (this.runs.get(sessionId)?.active ? "It is running already." : null);
    if (early) return this.refusedPlan(session, early);
    // Git too old for the checks (or not there): said in the dialog, and nothing is checked.
    const support = await gitSupport(this.deps.exec, process.env);
    if (support.refusal) return this.refusedPlan(session, support.refusal);
    const { git, options, previewDir, commit, repositoryChanged, first } = await this.checked(
      session,
      null,
      signal,
    );
    const refusal =
      this.refusal(sessionId, remote) ??
      (this.runs.get(sessionId)?.active ? "It is running already." : null) ??
      commit;
    return {
      sessionId,
      refusal,
      commands: [
        { name: "install", command: PROD_PREVIEW_COMMANDS.install },
        { name: "build", command: PROD_PREVIEW_COMMANDS.build },
        { name: "start", command: PROD_PREVIEW_COMMANDS.start },
      ],
      cwd: session.worktreePath ?? "",
      branch: git.branch,
      head: git.head,
      defaultBranch: git.defaultBranch,
      baseCommit: git.baseCommit,
      baseFrom: git.baseFrom,
      baseRepository: git.baseRepository,
      originMismatch: git.originMismatch,
      repositoryChanged,
      projectId: session.projectId ?? null,
      firstRepository: first,
      changedFiles: git.changed?.length ?? null,
      protectedChanged: options.protectedChanged,
      port: refusal ? null : await this.port(),
      home: dataDir(previewDir),
      migrations: options.migrations.result,
      empty: options.empty,
      copy: options.copy,
      kept: options.kept,
      credentials: options.credentials,
    };
  }

  /** The dialog's answer when no preview may be started here: the reason, and nothing read. */
  private refusedPlan(session: Session, refusal: string): ProdPreviewPlan {
    const no = { available: false, reason: refusal, notes: [] };
    return {
      sessionId: session.id,
      refusal,
      commands: [
        { name: "install", command: PROD_PREVIEW_COMMANDS.install },
        { name: "build", command: PROD_PREVIEW_COMMANDS.build },
        { name: "start", command: PROD_PREVIEW_COMMANDS.start },
      ],
      cwd: session.worktreePath ?? "",
      branch: null,
      head: null,
      defaultBranch: null,
      baseCommit: null,
      baseFrom: null,
      baseRepository: null,
      originMismatch: false,
      repositoryChanged: false,
      projectId: session.projectId ?? null,
      firstRepository: null,
      changedFiles: null,
      protectedChanged: null,
      port: null,
      home: dataDir(this.previewDir(session.id)),
      migrations: "unknown",
      empty: no,
      copy: no,
      kept: no,
      credentials: no,
    };
  }

  /**
   * `facts`, at most `MAX_CHECKS` at once (more wait their turn), ended when `signal` or the
   * service's own signal (the app quitting) is aborted: every git call it started ends with it,
   * and it throws instead of answering. Its scratch repository is removed on every path.
   */
  private async checked(session: Session, pinnedBase: string | null, signal?: AbortSignal) {
    const ended = signal ? AbortSignal.any([signal, this.closing.signal]) : this.closing.signal;
    await this.slot(ended);
    try {
      const facts = await this.facts(session, pinnedBase, ended);
      if (ended.aborted) throw conflict("The check was cancelled.", "prod_preview_cancelled");
      return facts;
    } finally {
      this.running--;
      for (const wake of this.waiting.splice(0)) wake();
    }
  }

  /** Wait for a free check slot; throws when `signal` is aborted first. */
  private async slot(signal: AbortSignal): Promise<void> {
    while (this.running >= MAX_CHECKS && !signal.aborted) {
      await new Promise<void>((resolve) => {
        // Woken by a free slot or by the abort, whichever comes first; either way the other
        // way of waking it is taken back, so nothing is left behind on the signal or the list.
        const wake = () => {
          signal.removeEventListener("abort", wake);
          const at = this.waiting.indexOf(wake);
          if (at >= 0) this.waiting.splice(at, 1);
          resolve();
        };
        this.waiting.push(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    if (signal.aborted) throw conflict("The check was cancelled.", "prod_preview_cancelled");
    this.running++;
  }

  async start(
    sessionId: string,
    req: StartProdPreviewRequest,
    remote: boolean,
    signal?: AbortSignal,
  ): Promise<ProdPreviewState> {
    if (remote) {
      throw forbidden(
        "Prod previews are started on the computer running the app.",
        "this_computer_only",
      );
    }
    const noCopy = this.copyRefusal(sessionId, req);
    if (noCopy) throw conflict(noCopy, "prod_preview_copy_unavailable");
    await this.ready;
    const session = this.deps.session(sessionId);
    if (!session) throw notFound("No such session");
    // Who may start one is decided before any git runs (and again when its turn comes).
    const refusal = this.refusal(sessionId, remote);
    if (refusal) throw conflict(refusal, "prod_preview_unavailable");
    // Read before the start waits its turn, so a slow check never holds up a stop; a stop of
    // this session meanwhile (from here on, the git version lookup included) ends the check's git
    // and drops the start.
    const checking = new AbortController();
    const checks = this.checking.get(sessionId) ?? new Set<AbortController>();
    checks.add(checking);
    this.checking.set(sessionId, checks);
    let facts: Facts;
    try {
      const support = await gitSupport(this.deps.exec, process.env);
      if (support.refusal) throw conflict(support.refusal, "prod_preview_git");
      const ended = signal ? AbortSignal.any([signal, checking.signal]) : checking.signal;
      facts = await this.checked(session, req.baseCommit, ended);
    } catch (error) {
      if (checking.signal.aborted) {
        throw conflict("It was stopped while it was being checked.", "prod_preview_stopped");
      }
      throw error;
    } finally {
      checks.delete(checking);
      if (checks.size === 0 && this.checking.get(sessionId) === checks) {
        this.checking.delete(sessionId);
      }
    }
    if (checking.signal.aborted) {
      throw conflict("It was stopped while it was being checked.", "prod_preview_stopped");
    }
    return this.exclusive(() => {
      if (checking.signal.aborted) {
        throw conflict("It was stopped while it was being checked.", "prod_preview_stopped");
      }
      return this.startNow(session, req, remote, facts);
    });
  }

  private async startNow(
    session: Session,
    req: StartProdPreviewRequest,
    remote: boolean,
    facts: Facts,
  ): Promise<ProdPreviewState> {
    const sessionId = session.id;
    const refusal = this.refusal(sessionId, remote);
    if (refusal) throw conflict(refusal, "prod_preview_unavailable");
    const current = this.runs.get(sessionId);
    if (current && (current.active || current.status === "stopping")) {
      throw conflict("It is running already.", "prod_preview_running");
    }
    const { git, options, previewDir, commit, recorded } = facts;
    if (git.baseRefused) {
      throw conflict(
        "The base commit in this start isn't the base branch's commit, or one before it. Look again before starting.",
        "prod_preview_base",
      );
    }
    if (!git.head || git.head !== req.head) {
      throw conflict(
        "The branch moved since the dialog showed it. Look again before starting.",
        "prod_preview_moved",
      );
    }
    if (commit) throw conflict(commit, "prod_preview_commit");
    if (req.homeMode === "copy" && !options.copy.available) {
      throw conflict(options.copy.reason ?? "", "prod_preview_copy");
    }
    if (req.homeMode === "kept" && !options.kept.available) {
      throw conflict(options.kept.reason ?? "", "prod_preview_kept");
    }
    if (req.credentials) {
      if (req.homeMode !== "copy") {
        throw conflict(
          "Credentials come only with a copy of your setup.",
          "prod_preview_credentials",
        );
      }
      if (git.baseMoved) {
        throw conflict(
          "The base branch has moved on since the dialog showed it. Look again before starting with your credentials.",
          "prod_preview_base_moved",
        );
      }
      const why = credentialsStartRefusal({
        refusal: options.credentials.available ? null : options.credentials.reason,
        protectedChanged: options.protectedChanged,
        acknowledged: req.acknowledgeProtected,
      });
      if (why) throw conflict(why, "prod_preview_credentials");
    }
    const homeRefusal = prodPreviewHomeRefusal({ home: previewDir, appHome: this.deps.appHome });
    if (homeRefusal) throw conflict(homeRefusal, "prod_preview_home");
    const port = await this.port();
    if (port === null) {
      throw conflict("No port is free for a prod preview (43300-43349).", "prod_preview_port");
    }
    if (req.credentials) {
      const ask = credentialsStartRequest(git, options.protectedChanged);
      if (!(await this.deps.confirm?.(ask))) {
        throw forbidden(
          "Not started: running it with your credentials wasn't allowed in the dialog on this computer's screen.",
          "prod_preview_not_confirmed",
        );
      }
      const recorded = recordCredentialsStart(this.deps.record, sessionId, {
        event: "credentials_start",
        at: new Date(this.deps.now()).toISOString(),
        from: "this_computer",
        branch: git.branch,
        head: git.head,
        changedFiles: git.changed?.length ?? null,
        protectedAcknowledged: req.acknowledgeProtected,
      });
      if (!recorded) {
        throw conflict(
          "The start couldn't be recorded in the session's timeline (it has no turn yet), so it isn't run with your credentials.",
          "prod_preview_record",
        );
      }
    }
    const run = makeRun(this.deps, {
      session,
      previewDir,
      port,
      req,
      branch: git.branch,
      originUrl: recorded?.url ?? null,
    });
    this.runs.set(sessionId, run);
    run.begin();
    return this.state(sessionId, remote);
  }

  /**
   * Change the setting (this computer only). Switching the credentials option on must also be
   * allowed in the dialog on this computer's screen; switching it off needn't.
   */
  async setSettings(next: ProdPreviewSettings, remote: boolean): Promise<ProdPreviewSettings> {
    if (remote) {
      throw forbidden("This is set on the computer running the app.", "this_computer_only");
    }
    if (next.credentialsOption && !this.copyAvailable) {
      throw conflict(PROD_PREVIEW_COPY_UNAVAILABLE, "prod_preview_copy_unavailable");
    }
    if (next.credentialsOption && !this.deps.settings.get().credentialsOption) {
      if (!this.deps.confirm) throw conflict(NO_LOCAL_CONFIRM, "prod_preview_no_confirm");
      if (!(await this.deps.confirm(CREDENTIALS_OPTION_REQUEST))) {
        throw forbidden(
          "Not switched on: it wasn't allowed in the dialog on this computer's screen.",
          "prod_preview_not_confirmed",
        );
      }
    }
    return this.deps.settings.set(next);
  }

  /** Stop it; delete its home when asked, and always when it had your credentials. */
  stop(sessionId: string, deleteHome: boolean, remote: boolean): Promise<ProdPreviewState> {
    // A start of this session still being checked is dropped, and its check's git ended, now: the
    // stop doesn't wait for it, and it can't start a preview after this stop.
    for (const checking of this.checking.get(sessionId) ?? []) checking.abort();
    this.checking.delete(sessionId);
    return this.exclusive(async () => {
      const run = this.runs.get(sessionId);
      const previewDir = this.previewDir(sessionId);
      if (run) {
        await run.stop();
        await run.settled();
      }
      const note = readHomeNote(previewDir);
      // Gone from its path at once, deleted before the stop answers (and before the next start
      // in the queue), without holding up the server.
      if (deleteHome || run?.spec.credentials || note?.credentials) await removeHome(previewDir);
      this.runs.delete(sessionId);
      return this.state(sessionId, remote);
    });
  }

  /** The address with the preview's install token (this computer only). */
  link(sessionId: string, remote: boolean): string {
    if (remote) {
      throw forbidden("The preview opens on the computer running the app.", "this_computer_only");
    }
    const run = this.runs.get(sessionId);
    const token = run?.status === "running" ? run.token() : null;
    if (!run || !token) {
      throw conflict("The prod preview isn't running.", "prod_preview_not_running");
    }
    return `http://127.0.0.1:${run.spec.port}/?token=${encodeURIComponent(token)}`;
  }

  /** The app is closing: every preview is asked to shut down, then ended; credential homes go. */
  async quitAll(): Promise<void> {
    this.closing.abort();
    for (const checks of this.checking.values()) for (const c of checks) c.abort();
    this.checking.clear();
    await Promise.all(
      [...this.runs.entries()].map(async ([sessionId, run]) => {
        await run.quit().catch(() => undefined);
        if (run.spec.credentials) {
          await run.settled().catch(() => undefined);
          // What isn't removed now is found and removed by the next start's sweep.
          await removeHome(this.previewDir(sessionId)).catch(() => undefined);
        }
      }),
    );
    this.runs.clear();
  }
}
