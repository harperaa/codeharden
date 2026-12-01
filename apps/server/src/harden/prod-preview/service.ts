import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_PREVIEW_PARENT_ENV,
  HARDEN_PREVIEW_SECRETS_ENV,
  HARDEN_PREVIEW_SECRETS_NONE,
  HardenSandboxesSettings,
  PROD_PREVIEW_COMMANDS,
  PROD_PREVIEW_MAX,
  PROD_PREVIEW_PORTS,
  type ProdPreviewList,
  type ProdPreviewPlan,
  type ProdPreviewState,
  type Project,
  type Session,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import { previewEnv } from "@codeden/providers";
import { readJsonFile } from "../../json-file";
import { conflict, forbidden, notFound } from "../../services/errors";
import type { Exec } from "../../services/exec";
import { isHardenWorkspace } from "../../services/harden/checkout";
import { hardenHomeMark, isDefaultHardenHome } from "../keychain-namespace";
import { copyHome } from "./copy-home";
import {
  credentialsStartRefusal,
  type IssueTrust,
  isPreviewInstance,
  startRefusal,
} from "./eligibility";
import { gitFacts } from "./git-facts";
import {
  dataDir,
  freshHome,
  noteHome,
  prodPreviewHome,
  prodPreviewHomeRefusal,
  readHomeNote,
  removeHome,
} from "./home";
import { planOptions } from "./plan";
import { recordCredentialsStart } from "./record";
import { ProdPreviewRun, type RunDeps, shellQuote } from "./run";
import { verifyCopy } from "./verify";

/** Variables that carry a credential, removed from a preview without the credentials tick. */
export const CREDENTIAL_VARS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "VERCEL_TOKEN",
  "VERCEL_OIDC_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
];

export interface ProdPreviewDeps extends RunDeps {
  /** The running app's home (the installed one, for the installed app). */
  appHome: string;
  exec: Exec;
  session: (id: string) => Session | undefined;
  project: (id: string) => Project | undefined;
  sandboxed: (sessionId: string) => boolean;
  issueTrust: (project: Project, number: number) => Promise<IssueTrust>;
  record: Parameters<typeof recordCredentialsStart>[0];
  /** This app's secret store is the OS keychain. */
  keychain: () => boolean;
  portFree: (port: number) => Promise<boolean>;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** The app's own process id, which the preview watches. */
  pid: number;
}

/**
 * Prod previews of this app's sessions (`docs/codeharden-prod-preview.md`). One per session, at
 * most `PROD_PREVIEW_MAX` at once. Starting is for this computer only; another device sees the
 * state and the log and can stop one.
 */
export class ProdPreviewService {
  private readonly runs = new Map<string, ProdPreviewRun>();

  constructor(private readonly deps: ProdPreviewDeps) {}

  private previewDir(sessionId: string): string {
    return prodPreviewHome(this.deps.appHome, sessionId);
  }

  private othersActive(sessionId: string): number {
    return [...this.runs.entries()].filter(([id, run]) => id !== sessionId && run.active).length;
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
      projectId: session.projectId ?? "",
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

  private async facts(session: Session) {
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    const git = await gitFacts(
      this.deps.exec,
      session.worktreePath ?? "",
      project?.defaultBranch ?? null,
    );
    let issue: IssueTrust | null = null;
    if (session.issue && project) {
      issue = await this.deps.issueTrust(project, session.issue.number).catch(() => null);
    }
    const previewDir = this.previewDir(session.id);
    const options = planOptions({
      appHome: this.deps.appHome,
      previewDir,
      session,
      project,
      git,
      kept: readHomeNote(previewDir),
      issue,
      keychain: this.deps.keychain(),
    });
    return { project, git, options, previewDir };
  }

  /** A free port of the range, none another preview holds. */
  private async port(): Promise<number | null> {
    const taken = new Set([...this.runs.values()].filter((r) => r.active).map((r) => r.spec.port));
    for (let port = PROD_PREVIEW_PORTS.from; port <= PROD_PREVIEW_PORTS.to; port++) {
      if (!taken.has(port) && (await this.deps.portFree(port))) return port;
    }
    return null;
  }

  async plan(sessionId: string, remote: boolean): Promise<ProdPreviewPlan> {
    const session = this.deps.session(sessionId);
    if (!session) throw notFound("No such session");
    const refusal =
      this.refusal(sessionId, remote) ??
      (this.runs.get(sessionId)?.active ? "It is running already." : null);
    const { project, git, options, previewDir } = await this.facts(session);
    const home = dataDir(previewDir);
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
      defaultBranch: project?.defaultBranch ?? null,
      changedFiles: git.changed?.length ?? null,
      protectedChanged: options.protectedChanged,
      port: refusal ? null : await this.port(),
      home,
      migrations: options.migrations.result,
      empty: options.empty,
      copy: options.copy,
      kept: options.kept,
      credentials: options.credentials,
    };
  }

  async start(
    sessionId: string,
    req: StartProdPreviewRequest,
    remote: boolean,
  ): Promise<ProdPreviewState> {
    if (remote)
      throw forbidden(
        "Prod previews are started on the computer running the app.",
        "this_computer_only",
      );
    const session = this.deps.session(sessionId);
    if (!session) throw notFound("No such session");
    const refusal = this.refusal(sessionId, remote);
    if (refusal) throw conflict(refusal, "prod_preview_unavailable");
    if (this.runs.get(sessionId)?.active)
      throw conflict("It is running already.", "prod_preview_running");
    const { project, git, options, previewDir } = await this.facts(session);
    if (!git.head || git.head !== req.head) {
      throw conflict(
        "The branch moved since the dialog showed it. Look again before starting.",
        "prod_preview_moved",
      );
    }
    if (req.homeMode === "copy" && !options.copy.available)
      throw conflict(options.copy.reason ?? "", "prod_preview_copy");
    if (req.homeMode === "kept" && !options.kept.available)
      throw conflict(options.kept.reason ?? "", "prod_preview_kept");
    if (req.credentials) {
      if (req.homeMode !== "copy")
        throw conflict(
          "Credentials come only with a copy of your setup.",
          "prod_preview_credentials",
        );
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
    if (port === null)
      throw conflict("No port is free for a prod preview (43300-43349).", "prod_preview_port");
    if (req.credentials) {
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
    const run = this.makeRun(session, project, previewDir, port, req, git);
    this.runs.set(sessionId, run);
    run.begin();
    return this.state(sessionId, remote);
  }

  private makeRun(
    session: Session,
    project: Project | undefined,
    previewDir: string,
    port: number,
    req: StartProdPreviewRequest,
    git: { branch: string | null; head: string | null },
  ): ProdPreviewRun {
    const home = dataDir(previewDir);
    const credentials = req.credentials;
    const mark = isDefaultHardenHome(this.deps.appHome)
      ? "default"
      : hardenHomeMark(this.deps.appHome);
    const emptyGh = join(previewDir, "gh-empty");
    const env = previewEnv(
      {
        [HARDEN_PREVIEW_SECRETS_ENV]: credentials ? `read:${mark}` : HARDEN_PREVIEW_SECRETS_NONE,
        [HARDEN_PREVIEW_PARENT_ENV]: String(this.deps.pid),
        ...(credentials ? {} : { GH_CONFIG_DIR: emptyGh }),
      },
      this.deps.env,
    );
    if (!credentials) for (const name of CREDENTIAL_VARS) delete env[name];
    const cli = "node apps/cli/dist/cli.js";
    const copied = {
      settings: readJsonFile(join(this.deps.appHome, "settings.json")),
      defaultBackend: HardenSandboxesSettings.safeParse(
        readJsonFile(join(this.deps.appHome, "harden-sandboxes.json")),
      ).data?.defaultBackend,
    };
    const at = new Date(this.deps.now()).toISOString();
    return new ProdPreviewRun(
      {
        sessionId: session.id,
        projectId: project?.id ?? session.projectId ?? "",
        cwd: session.worktreePath ?? "",
        home,
        port,
        homeMode: req.homeMode,
        credentials,
        branch: git.branch,
        head: req.head,
        env,
        commands: {
          install: PROD_PREVIEW_COMMANDS.install,
          build: PROD_PREVIEW_COMMANDS.build,
          start: `${cli} --home ${shellQuote(home)} --port ${port} --no-open`,
        },
        stopCommand: `${cli} stop --home ${shellQuote(home)}`,
        prepareHome: async (log) => {
          if (req.homeMode === "kept") {
            const note = readHomeNote(previewDir);
            noteHome(previewDir, { mode: note?.mode ?? "empty", credentials: false, at });
          } else {
            freshHome(previewDir, { mode: req.homeMode, credentials, at });
          }
          if (!credentials) mkdirSync(emptyGh, { recursive: true, mode: 0o700 });
          if (req.homeMode !== "copy") return;
          const result = await copyHome({
            from: this.deps.appHome,
            to: home,
            projectsDir: join(previewDir, "projects"),
            credentials,
            exec: this.deps.exec,
            now: () => new Date(this.deps.now()),
            progress: log,
          });
          log(`Copied ${result.projects} projects (${result.cloned} cloned).`);
          for (const line of result.notCopied) log(line);
        },
        verify: (base, token) =>
          req.homeMode === "copy"
            ? verifyCopy({ home, base, token, ...copied, fetch: this.deps.fetch })
            : Promise.resolve(null),
      },
      this.deps,
    );
  }

  /** Stop it; delete its home when asked, and always when it had your credentials. */
  async stop(sessionId: string, deleteHome: boolean, remote: boolean): Promise<ProdPreviewState> {
    const run = this.runs.get(sessionId);
    const previewDir = this.previewDir(sessionId);
    if (run) {
      await run.stop();
      await run.settled();
    }
    const note = readHomeNote(previewDir);
    if (deleteHome || run?.spec.credentials || note?.credentials) removeHome(previewDir);
    this.runs.delete(sessionId);
    return this.state(sessionId, remote);
  }

  /** The address with the preview's install token (this computer only). */
  link(sessionId: string, remote: boolean): string {
    if (remote)
      throw forbidden("The preview opens on the computer running the app.", "this_computer_only");
    const run = this.runs.get(sessionId);
    const token = run?.status === "running" ? run.token() : null;
    if (!run || !token)
      throw conflict("The prod preview isn't running.", "prod_preview_not_running");
    return `http://127.0.0.1:${run.spec.port}/?token=${encodeURIComponent(token)}`;
  }

  /** The app is closing: every preview is asked to shut down, then ended; credential homes go. */
  async quitAll(): Promise<void> {
    await Promise.all(
      [...this.runs.entries()].map(async ([sessionId, run]) => {
        await run.quit().catch(() => undefined);
        if (run.spec.credentials) {
          await run.settled().catch(() => undefined);
          try {
            removeHome(this.previewDir(sessionId));
          } catch {
            // Found and removed by the next start's sweep.
          }
        }
      }),
    );
    this.runs.clear();
  }
}
