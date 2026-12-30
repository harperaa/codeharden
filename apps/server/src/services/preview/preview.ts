import {
  type FactoryPreview,
  isFactoryMode,
  type PreviewAction,
  type Project,
  tracksWork,
} from "@codeden/contracts";
import { conflict, errorMessage } from "../errors";
import type { ProjectService } from "../projects/project-service";
import { type Checkout, inside } from "./checkout";
import { endEarlier, forgetRecord, listening, recordsDir, type Unsure } from "./leftovers";
import type { Program } from "./ownership";
import { discover } from "./plan";
import { localUrl, PreviewProcess } from "./process";

/** The desktop app gives a server that closes 20 seconds for all of it. */
const CLOSE_MS = 12_000;

const named = (programs: Program[]) =>
  programs.map(({ pid, name }) => `${name} (process ${pid})`).join(" or ");
/** With more than a few, naming them helps nobody. */
const mayBe = (programs: Program[]) =>
  programs.length > 0 && programs.length <= 3 ? ` It may be ${named(programs)}.` : "";

/** What is left of an app, for the person to decide on: CodeDen ends nothing it isn't sure of. */
const leftText = (maybe: Program[]) =>
  `The app stopped, but something it started still runs, and CodeDen can't tell which program that is.${mayBe(maybe)} Look for it in your system's task list and end it there.`;

function unsureText({ address, who }: Unsure): string {
  if (address)
    return `${address} still answers${who.length > 0 ? `, from ${named(who)}` : ""}. That may be this app, from before CodeDen was closed, or another program of yours. CodeDen can't tell for sure, so it left it running. If it is this app, end it yourself, then try again.`;
  return `Something this app started before CodeDen was closed may still run.${mayBe(who)} CodeDen can't tell for sure, so it left it alone. If it belongs to this app, end it in your system's task list.`;
}

/** What stays on purpose, by the rule in `belongs.ts` (the providers' `processes`). */
const staysText = (programs: Program[]) =>
  `Left running: ${[...new Set(programs.map((p) => p.name))].join(", ")}. CodeDen doesn't end databases, or programs with a window you may be using.`;

function initial(project: Project, note?: string): FactoryPreview {
  return {
    phase: note ? "failed" : "idle",
    branch:
      project.kind === "github" ? project.github.defaultBranch : (project.defaultBranch ?? "main"),
    sha: null,
    syncedAt: null,
    localNote: null,
    note: null,
    plan: null,
    url: null,
    error: note ?? null,
    output: "",
  };
}

/** One preview per project shared across all views. Only an explicit start
 * authorizes local execution. Changing the launch plan requires another start. */
class Preview {
  readonly state: FactoryPreview;
  private generation = 0;
  private readonly child: PreviewProcess;
  /** Setup commands, which may have started what the app needs, such as a database: it stays for
   * as long as the app is wanted, also while that starts again. */
  private readonly setup: PreviewProcess;
  private approved: string | null = null;
  private installed?: string;
  private pending?: Promise<void>;
  private mergedAgain = false;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly checkout: Checkout,
    private readonly project: () => Project,
    /** What runs from before is ended first (`FactoryPreviews.start`). */
    private readonly cleared: Promise<void>,
    note?: string,
  ) {
    this.state = initial(project(), note);
    const stays = (programs: Program[]) => {
      this.state.note = staysText(programs);
    };
    this.child = new PreviewProcess(checkout.home, project().id, stays);
    this.setup = new PreviewProcess(checkout.home, project().id, stays);
  }

  private cancel() {
    this.generation++;
    this.approved = null;
    clearInterval(this.timer);
  }
  async stop(withinMs?: number) {
    this.cancel();
    const generation = this.generation;
    // What setup left running goes too, so the next start has to set it up again.
    if (this.setup.isRunning) this.installed = undefined;
    this.state.note = null;
    const all = await Promise.all([this.child.stop(withinMs), this.setup.stop(withinMs)]);
    const isGone = all.every((s) => s.isGone);
    // Something else began meanwhile, and what is shown is about that.
    if (generation !== this.generation) return;
    this.state.url = null;
    this.state.phase = isGone ? "idle" : "failed";
    this.state.error = isGone ? null : leftText(all.flatMap((s) => s.maybe));
    this.state.plan = null;
    this.state.output = "";
  }
  async close() {
    this.closed = true;
    const until = Date.now() + CLOSE_MS;
    await this.stop(CLOSE_MS);
    await this.pending;
    const left = Math.max(0, until - Date.now());
    await Promise.all([this.child.settle(left), this.setup.settle(left)]);
  }

  async act(req: PreviewAction) {
    if (req.action === "stop") return this.stop();
    if (this.pending)
      throw conflict("A sync is already running. Try again shortly.", "preview_busy");
    if (req.action === "start") {
      if (this.state.phase !== "ready" || req.planId !== this.state.plan?.id)
        throw conflict("The launch commands changed. Review them first.", "preview_changed");
      this.approved = req.planId;
      this.state.output = "";
      this.timer = setInterval(() => this.sync(false), 30_000);
      this.timer.unref();
    }
    this.sync(false, req.action === "refresh");
  }

  sync(background: boolean, restart = false) {
    if (this.closed) return;
    if (this.pending) {
      if (background) this.mergedAgain = true;
      return;
    }
    const launch = !!this.approved;
    if (!background && !launch && this.state.phase === "ready") this.state.plan = null;
    if (!background && this.state.phase !== "running") this.state.phase = "syncing";
    const generation = this.generation;
    this.pending = this.update(background, restart, generation)
      .catch((error) => {
        if (generation !== this.generation) return;
        const detail = errorMessage(error);
        if (background && !launch) {
          this.state.localNote = detail;
          return;
        }
        if (this.state.phase === "running") {
          this.state.error = detail;
          return;
        }
        this.failed(detail);
      })
      .finally(() => {
        this.pending = undefined;
        if (this.mergedAgain) {
          this.mergedAgain = false;
          this.sync(true);
        }
      });
  }

  private failed(detail: string) {
    this.cancel();
    this.state.url = null;
    this.state.phase = "failed";
    this.state.error = detail;
  }

  /** The command is over. What it may have left running ends with it, before it is called over. */
  private async exited(run: number, detail: string) {
    if (run !== this.generation) return;
    const { isGone, maybe } = await this.child.stop();
    if (run === this.generation) this.failed(isGone ? detail : `${detail} ${leftText(maybe)}`);
  }

  private async update(background: boolean, restart: boolean, generation: number) {
    const state = this.state;
    const project = this.project();
    if (
      this.approved &&
      (project.archivedAt ||
        !isFactoryMode(project.autonomyMode) ||
        !tracksWork(project) ||
        project.remoteWarning)
    )
      return this.stop();
    await this.cleared;
    const target = await this.checkout.fetch(project);
    if (generation !== this.generation) return;
    state.localNote = await this.checkout.syncOriginal(target);
    if (generation !== this.generation) return;
    if (background && !this.approved) return;
    state.syncedAt = new Date().toISOString();
    state.error = null;
    if (
      !restart &&
      state.sha === target.sha &&
      (state.phase === "running" || state.phase === "starting")
    )
      return;
    const run = ++this.generation;
    state.phase = "syncing";
    try {
      state.note = null;
      const { isGone, maybe } = await this.child.stop();
      if (run !== this.generation) return;
      state.url = null;
      // What is left of the last one is said, and is no reason to miss a merge.
      if (!isGone) state.error = leftText(maybe);
      await this.checkout.update(target);
      if (run !== this.generation) return;
      state.sha = target.sha;
      state.branch = target.branch;
      const { plan, dependencies } = await discover(target.root);
      if (run !== this.generation) return;
      state.plan = plan;
      if (plan.id !== this.approved) {
        if (this.approved) state.error = "Launch commands changed. Review them before continuing.";
        this.cancel();
        state.phase = "ready";
        return;
      }
      const url = plan.port ? `http://localhost:${plan.port}/` : null;
      if (url && (await listening(url)))
        throw new Error(`Port ${plan.port} is already in use. Stop the other server and retry.`);
      if (run !== this.generation) return;
      state.output = "";
      if (this.installed !== dependencies) {
        state.phase = "installing";
        await this.setup.stop();
        if (run !== this.generation) return;
        for (const command of plan.setup) {
          const at = { folder: target.root, cwd: target.root };
          const code = await this.setup.run(at, command, (s) => this.append(run, s));
          if (run !== this.generation) return;
          if (code !== 0) throw new Error("Project setup failed. Check the output and retry.");
        }
        this.installed = dependencies;
      }
      const cwd = await inside(target.root, plan.cwd);
      if (run !== this.generation) return;
      state.phase = "starting";
      let log = "";
      void this.child
        .run({ folder: target.root, cwd }, plan.command, (s) => {
          this.append(run, s);
          log = (log + s).slice(-4096);
        })
        .then(
          (code) => this.exited(run, `The app exited (code ${code ?? "unknown"}).`),
          (error) => {
            if (run === this.generation) this.failed(errorMessage(error));
          },
        );
      void this.waitForApp(run, () => localUrl(log) ?? url);
    } catch (e) {
      if (run === this.generation) this.failed(errorMessage(e));
    }
  }
  private append(run: number, text: string) {
    if (run === this.generation) this.state.output = (this.state.output + text).slice(-8192);
  }
  private async waitForApp(run: number, url: () => string | null) {
    const started = Date.now();
    while (this.generation === run) {
      const candidate = url();
      if (candidate && (await listening(candidate))) {
        if (run !== this.generation) return;
        this.child.answersAt(candidate);
        this.state.url = candidate;
        this.state.phase = "running";
        return;
      }
      if (run !== this.generation) return;
      if (Date.now() - started > 30_000) this.state.phase = "running";
      await new Promise<void>((resolve) => setTimeout(resolve, 750).unref());
    }
  }
}

export class FactoryPreviews {
  private readonly previews = new Map<string, Preview>();
  /** What may be left of a project's app from before: said until something is done there. */
  private readonly unsure = new Map<string, Unsure[]>();
  private cleared: Promise<void> = Promise.resolve();
  constructor(
    private readonly projects: Pick<ProjectService, "get">,
    private readonly checkout: Checkout,
  ) {}
  /** Ends what is left of the apps from before, should the server not have lived to do it. */
  start() {
    this.cleared = endEarlier(recordsDir(this.checkout.home)).then(
      (unsure) => {
        for (const one of unsure)
          this.unsure.set(one.projectId, [...(this.unsure.get(one.projectId) ?? []), one]);
      },
      () => {},
    );
  }
  private get(id: string) {
    const found = this.previews.get(id);
    if (found) return found;
    const project = () => this.projects.get(id);
    const preview = new Preview(this.checkout, project, this.cleared, this.note(id));
    this.previews.set(id, preview);
    return preview;
  }
  private note(id: string): string | undefined {
    const [first] = this.unsure.get(id) ?? [];
    return first && unsureText(first);
  }
  status(id: string) {
    return this.previews.get(id)?.state ?? initial(this.projects.get(id), this.note(id));
  }
  async act(id: string, req: PreviewAction) {
    const preview = this.get(id);
    // The person has seen it, and it is theirs to end.
    for (const { file } of this.unsure.get(id) ?? []) forgetRecord(file);
    this.unsure.delete(id);
    await preview.act(req);
    return preview.state;
  }
  merged(id: string) {
    this.get(id).sync(true);
  }
  /** One that won't stop never keeps the server from closing the rest properly. */
  async close() {
    await Promise.allSettled([...this.previews.values()].map((p) => p.close()));
  }
}
