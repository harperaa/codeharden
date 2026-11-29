import { join } from "node:path";
import {
  type DevPreviewLimits,
  type DevPreviewLimitsView,
  type DevPreviewLog,
  type DevPreviewProject,
  type DevPreviewSandbox,
  type DevPreviewSettings,
  type DevPreviewState,
  type DevPreviewStopAll,
  devPreviewBaseKey,
  devPreviewSessionKey,
  type Project,
  type Session,
} from "@codeden/contracts";
import { conflict, notFound } from "../errors";
import type { Exec } from "../exec";
import { BasePreviews } from "./base-previews";
import { DevServers } from "./dev-servers";
import {
  previewBaseBranch,
  recommendDevPreview,
  sessionUnavailable,
  suggestDevCommand,
} from "./eligibility";
import { type LeftoverOps, RunningRegistry } from "./leftovers";
import { PreparedStore } from "./lockfile";
import { isListening, PortAllocator, portIsFree } from "./ports";
import { Preview, type PreviewDeps, type PreviewHandle, type PreviewTarget } from "./preview";
import { type SpawnPreview, spawnPreview } from "./process";
import { type SandboxPreviewPort, SandboxPreviews } from "./sandbox-port";
import { SandboxPreview } from "./sandbox-preview";
import { notConfigured, PreviewStarter } from "./starter";
import { forgettable, previewState, stopReason } from "./state";
import type { DevPreviewStore } from "./store";

export interface DevPreviewDeps {
  /** The app's home: the base checkouts and the service's own files live under it. */
  home: string;
  store: DevPreviewStore;
  /** Throws when the project doesn't exist. */
  project: (id: string) => Project;
  session: (id: string) => Session | undefined;
  /** The session's files are not on this computer (it runs on another runner). */
  sandboxed: (sessionId: string) => boolean;
  /** Sessions in the app's sandboxes run their preview there (`sandbox-preview.ts`). */
  sandbox?: SandboxPreviewPort;
  exec: Exec;
  log?: (message: string) => void;
  // Replaced in tests:
  spawn?: SpawnPreview;
  isListening?: (port: number) => Promise<boolean>;
  portIsFree?: (port: number) => Promise<boolean>;
  leftoverOps?: LeftoverOps;
  now?: () => number;
  exists?: (path: string) => boolean;
  tickMs?: number;
  baseCheckEveryMs?: number;
  stopGraceMs?: number;
  startTimeoutMs?: number;
  prepareTimeoutMs?: number;
  /** The shortest time between two looks at a sandbox's preview (default 2 s). */
  sandboxPollEveryMs?: number;
  /** How long a sandbox's runner may stay unreachable before its preview counts as ended. */
  sandboxUnreachableMs?: number;
}

/**
 * Dev previews (`docs/dev-preview.md`): a project's confirmed dev command, run in a session's
 * worktree or in a checkout of the base branch, with its link shown once something listens.
 *
 * Only a person starts one, through the routes; there is no agent tool. Nothing runs for a
 * project until a person confirmed its command on this computer (`setProject`), and the
 * command comes from the store alone: no method here takes one from a request to run it, and
 * nothing is read from the repository.
 */
export class DevPreviewService {
  private readonly previews = new Map<string, PreviewHandle>();
  private readonly starter: PreviewStarter;
  private readonly sandboxes: SandboxPreviews;
  private readonly registry: RunningRegistry;
  private readonly prepared: PreparedStore;
  private readonly previewDeps: PreviewDeps;
  private readonly bases: BasePreviews;
  /** The Dev Servers page: every preview in one list, and stopping them. */
  readonly servers: DevServers;
  private readonly now: () => number;
  private serverPort: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  /** Sandbox previews whose poll or stop is still out (`besideTheLoop`). */
  private readonly sandboxWork = new Set<SandboxPreview>();
  private readonly onExit = () => {
    for (const preview of this.previews.values()) preview.killNow();
  };

  constructor(private readonly deps: DevPreviewDeps) {
    const dir = join(deps.home, "dev-preview");
    this.now = deps.now ?? Date.now;
    this.starter = new PreviewStarter({
      store: deps.store,
      allocator: new PortAllocator(deps.portIsFree ?? portIsFree),
      previews: () => [...this.previews.values()],
      session: deps.session,
      serverPort: () => this.serverPort,
    });
    this.registry = new RunningRegistry(join(dir, "running.json"), deps.leftoverOps, this.now);
    this.prepared = new PreparedStore(join(dir, "prepared.json"));
    this.previewDeps = {
      spawn: deps.spawn ?? spawnPreview,
      isListening: deps.isListening ?? isListening,
      now: this.now,
      registry: this.registry,
      prepared: this.prepared,
      stopGraceMs: deps.stopGraceMs ?? 5_000,
      startTimeoutMs: deps.startTimeoutMs ?? 5 * 60_000,
      prepareTimeoutMs: deps.prepareTimeoutMs ?? 15 * 60_000,
      linkable: (port) => !this.starter.reserved().has(port),
    };
    this.sandboxes = new SandboxPreviews({
      port: deps.sandbox,
      limits: () => deps.store.limits(),
      reserved: () => this.starter.reserved(),
      now: this.now,
      pollEveryMs: deps.sandboxPollEveryMs ?? 2_000,
      unreachableMs: deps.sandboxUnreachableMs ?? 60_000,
      log: deps.log,
    });
    this.bases = new BasePreviews({
      dir: join(dir, "base"),
      store: deps.store,
      exec: deps.exec,
      project: (id) => this.findProject(id),
      preview: (target) => this.previewFor(target),
      existing: (key) => this.previews.get(key),
      begin: (preview, opts) => this.starter.begin(preview, opts),
      prepared: this.prepared,
      now: this.now,
      checkEveryMs: deps.baseCheckEveryMs ?? 90_000,
      log: deps.log,
    });
    this.servers = new DevServers({
      previews: () => [...this.previews.values()],
      baseState: (id, remote) => this.baseState(id, remote),
      sessionState: (id, remote) => this.sessionState(id, remote),
      project: (id) => this.findProject(id),
      session: deps.session,
      stopSession: (id) => this.stopSession(id),
      switchPmOff: (id) => this.setPm(id, false),
      holdBases: () => this.bases.holdAll(),
      cancelPending: () => this.starter.cancelPending(),
    });
  }

  /** End what a crash left behind, start following base branches, and begin ticking. */
  start(opts: { port?: number } = {}): void {
    this.serverPort = opts.port ?? null;
    const ended = this.registry.cleanUp();
    if (ended.length > 0) {
      this.deps.log?.(`[dev-preview] ended ${ended.length} preview(s) left from an earlier run`);
    }
    process.on("exit", this.onExit);
    this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? 1_000);
    this.timer.unref?.();
    this.bases.checkDue(true);
  }

  /** Stop every preview. Called when the app closes. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // No start after this, including one a base-branch check still under way would make.
    this.bases.close();
    await this.starter.close();
    // A look at a base branch that is under way gets a moment to finish; whatever it does
    // after that, it can't start anything.
    await Promise.race([this.bases.idle(), new Promise((r) => setTimeout(r, 5_000).unref?.())]);
    const all = [...this.previews.values()];
    await Promise.all(all.filter((p) => p.active).map((p) => p.stop("off")));
    // Also the ones a person stopped a moment ago, whose processes are still ending.
    await Promise.all(all.map((p) => p.ended()));
    // Last: until here an exit of the process still forces what is left to end.
    process.off("exit", this.onExit);
  }

  /**
   * One look at everything: stop previews whose session ended, see whether a starting one
   * listens yet, and check the base branches that are due.
   */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    const aside: Promise<void>[] = [];
    try {
      for (const [key, preview] of [...this.previews]) {
        if (!preview.active) {
          if (this.forgettable(preview)) this.previews.delete(key);
          continue;
        }
        const gone = this.noLongerAllowed(preview);
        // A sandbox's preview asks its runner, which may be slow or never answer: it is looked
        // at beside the loop, so no other preview (a local one least of all) waits on it.
        if (preview instanceof SandboxPreview) {
          const work = this.besideTheLoop(preview, gone);
          if (work) aside.push(work);
          continue;
        }
        if (gone) await preview.stop("stopped", gone);
        else await preview.poll();
      }
      this.bases.checkDue(false);
    } finally {
      this.ticking = false;
    }
    // This tick's own looks at sandboxes; a later tick isn't held by them.
    await Promise.all(aside);
  }

  /**
   * A sandbox preview's poll or stop, one at a time per preview (review fixes 2, F8); null while
   * the last one is still out, so a runner that never answers holds only its own preview. Each
   * ask is bounded by its own request deadline (`sandbox-preview.ts`).
   */
  private besideTheLoop(preview: SandboxPreview, gone: string | null): Promise<void> | null {
    if (this.sandboxWork.has(preview)) return null;
    const work = (gone ? preview.stop("stopped", gone) : preview.poll())
      .catch((error: unknown) =>
        this.deps.log?.(`dev preview: a sandbox's preview: ${(error as Error).message}`),
      )
      .finally(() => this.sandboxWork.delete(preview));
    this.sandboxWork.add(preview);
    return work;
  }

  /** Resolves when the base-branch work under way is done. For tests. */
  idle(): Promise<void> {
    return this.bases.idle();
  }

  limits(remote: boolean): DevPreviewLimitsView {
    return { limits: this.deps.store.limits(), remote };
  }

  setLimits(limits: DevPreviewLimits): DevPreviewLimitsView {
    return { limits: this.deps.store.setLimits(limits), remote: false };
  }

  project(projectId: string, remote: boolean): DevPreviewProject {
    const project = this.deps.project(projectId);
    const config = this.deps.store.config(projectId);
    // For this computer only, and with stored settings too: the form says when those can't work.
    const recommended = remote ? null : recommendDevPreview(project.path);
    return {
      projectId,
      config,
      // Whole settings are the better offer; one for a single field would contradict them.
      // With stored settings it is still sent while they have no prepare command: the form
      // offers that one, since a fresh checkout has nothing installed.
      suggestion:
        config?.prepareCommand || remote || recommended ? null : suggestDevCommand(project.path),
      recommended,
      baseBranch: previewBaseBranch(project),
      notice: null,
      remote,
    };
  }

  /**
   * A person confirmed these commands for the project, on this computer. Everything running
   * under the old ones stops; session previews stay off until a person turns them on again.
   */
  async setProject(projectId: string, settings: DevPreviewSettings): Promise<DevPreviewProject> {
    const project = this.deps.project(projectId);
    if (project.archivedAt) throw conflict("The project is archived.", "project_archived");
    this.deps.store.confirm(projectId, settings, new Date(this.now()), previewBaseBranch(project));
    await this.stopProject(projectId, "The dev preview's settings changed. Turn it on again.");
    if (settings.pmEnabled) void this.bases.ensure(projectId, true).catch(() => {});
    return this.project(projectId, false);
  }

  /** Forget the project's commands and stop its previews. Nothing can run for it afterwards. */
  async removeProject(projectId: string): Promise<DevPreviewProject> {
    const project = this.deps.project(projectId);
    this.deps.store.remove(projectId);
    await this.stopProject(projectId, null);
    const kept = await this.bases.forget(project);
    for (const [key, preview] of this.previews) {
      if (preview.target.projectId === projectId) this.previews.delete(key);
    }
    return { ...this.project(projectId, false), notice: kept };
  }

  /** The PM thread's preview on (starts it) or off (stops it); the choice is kept. */
  async setPm(projectId: string, enabled: boolean): Promise<DevPreviewState> {
    this.deps.project(projectId);
    if (!this.deps.store.setPmEnabled(projectId, enabled)) throw notConfigured();
    await this.bases.ensure(projectId, true);
    return this.baseState(projectId, false);
  }

  /** Look for new commits on the base branch now, and (re)start the PM thread's preview. */
  async updateBase(projectId: string): Promise<DevPreviewState> {
    this.deps.project(projectId);
    const config = this.deps.store.config(projectId);
    if (!config) throw notConfigured();
    if (!config.pmEnabled) throw conflict("The PM thread's preview is off.", "preview_off");
    await this.bases.ensure(projectId, true);
    return this.baseState(projectId, false);
  }

  baseState(projectId: string, remote: boolean): DevPreviewState {
    const project = this.deps.project(projectId);
    const key = devPreviewBaseKey(projectId);
    return this.state(
      { key, kind: "base", projectId, sessionId: null },
      this.bases.unavailable(project),
      remote,
    );
  }

  sessionState(sessionId: string, remote: boolean): DevPreviewState {
    const session = this.deps.session(sessionId);
    if (!session?.projectId) throw notFound("Session not found");
    const key = devPreviewSessionKey(sessionId);
    return this.state(
      { key, kind: "session", projectId: session.projectId, sessionId },
      this.unavailable(session),
      remote,
    );
  }

  async startSession(sessionId: string): Promise<DevPreviewState> {
    let session = this.deps.session(sessionId);
    if (!session?.projectId) throw notFound("Session not found");
    if (!this.deps.store.config(session.projectId)) throw notConfigured();
    const sandbox = this.sandboxes.of(sessionId);
    if (sandbox) {
      // A sandbox the lifecycle stopped runs again first; why it can't is the person's answer.
      await this.sandboxes.wake(sessionId);
      session = this.deps.session(sessionId) ?? session;
    }
    const reason = this.unavailable(session);
    const cwd = sandbox ? session.cwd : session.worktreePath;
    if (reason || !cwd || !session.projectId) {
      throw conflict(reason ?? "No worktree", "unavailable");
    }
    const target: PreviewTarget = {
      key: devPreviewSessionKey(sessionId),
      kind: "session",
      projectId: session.projectId,
      sessionId,
      cwd,
    };
    await this.starter.begin(this.previewFor(target, sandbox), { byPerson: true });
    return this.sessionState(sessionId, false);
  }

  async stopSession(sessionId: string): Promise<DevPreviewState> {
    await this.previews.get(devPreviewSessionKey(sessionId))?.stop("off");
    return this.sessionState(sessionId, false);
  }

  /**
   * The session's preview in its sandbox: whether it runs (the sandbox counts as in use), its
   * end with the sandbox (a stop or a rollover, said plainly), and its link for the browser panel.
   */
  get inSandboxes() {
    const of = (sessionId: string) => this.previews.get(devPreviewSessionKey(sessionId));
    return {
      running: (sessionId: string) => of(sessionId)?.where === "sandbox" && !!of(sessionId)?.active,
      ended: (sessionId: string, message: string) => this.sandboxes.ended(of(sessionId), message),
      link: (sessionId: string) => this.sandboxes.link(of(sessionId)),
    };
  }

  log(key: string): DevPreviewLog {
    return { key, lines: this.previews.get(key)?.log() ?? [] };
  }

  /** Stop every preview of every project (`DevServers.stopAll`). */
  stopAll(): Promise<DevPreviewStopAll> {
    return this.servers.stopAll();
  }

  /** Where the project's base checkout is, or will be; null for a project that is gone. */
  baseCheckoutPath(projectId: string): string | null {
    const project = this.findProject(projectId);
    return project ? this.bases.path(project) : null;
  }

  private findProject(id: string): Project | undefined {
    try {
      return this.deps.project(id);
    } catch {
      return undefined;
    }
  }

  private unavailable(session: Session | undefined): string | null {
    const project = session?.projectId ? this.findProject(session.projectId) : undefined;
    return sessionUnavailable(session, project, {
      sandboxed: session ? this.deps.sandboxed(session.id) : false,
      inSandbox: session ? this.sandboxes.of(session.id) !== null : false,
      exists: this.deps.exists,
    });
  }

  /** Why a running preview must stop now, or null. */
  private noLongerAllowed(preview: PreviewHandle): string | null {
    return stopReason(preview, this.deps.store.config(preview.target.projectId), (id) =>
      this.unavailable(this.deps.session(id)),
    );
  }

  /** A preview nobody is looking at any more: its log and state can go. */
  private forgettable(preview: PreviewHandle): boolean {
    const { projectId, sessionId } = preview.target;
    return forgettable(preview, {
      projectGone: !this.findProject(projectId) || !this.deps.store.config(projectId),
      session: sessionId ? this.deps.session(sessionId) : undefined,
    });
  }

  private previewFor(
    target: PreviewTarget,
    sandbox: DevPreviewSandbox | null = null,
  ): PreviewHandle {
    const existing = this.previews.get(target.key);
    const where = sandbox ? "sandbox" : "here";
    if (existing && existing.target.cwd === target.cwd && existing.where === where) return existing;
    // The folder or the place changed (a worktree made again elsewhere, a sandbox): the old
    // one's process goes first.
    void existing?.stop("off");
    const preview = sandbox
      ? this.sandboxes.make(target, sandbox)
      : new Preview(target, this.previewDeps);
    this.previews.set(target.key, preview);
    return preview;
  }

  private async stopProject(projectId: string, message: string | null): Promise<void> {
    const mine = [...this.previews.values()].filter((p) => p.target.projectId === projectId);
    await Promise.all(
      mine.map((p) => (p.active && message ? p.stop("stopped", message) : p.stop("off"))),
    );
  }

  private state(
    target: Omit<PreviewTarget, "cwd">,
    unavailable: string | null,
    remote: boolean,
  ): DevPreviewState {
    const isBase = target.kind === "base";
    const parts = {
      config: this.deps.store.config(target.projectId),
      baseNote: isBase ? this.bases.note(target.projectId) : null,
      base: isBase ? this.bases.info(target.projectId) : null,
      sandbox: target.sessionId ? this.sandboxes.of(target.sessionId) : null,
    };
    return previewState(target, this.previews.get(target.key), parts, unavailable, remote);
  }
}
