import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  checksOf,
  checkTimeoutMs,
  type GithubChecksSummary,
  LOCAL_CHECK_OUTPUT_KEPT,
  type LocalCheckResult,
  type LocalCheckRun,
  type Project,
  type ProjectCheck,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import type { Exec } from "../exec";
import { git, runGit } from "../factory/setup-git";
import { EMPTY_CHECKS } from "../github/rows";
import { readProjectConfig } from "../projects/project-config";
import type { RunnerPort } from "../runner-port";
import type { LocalWorkStore } from "./store";

/**
 * The CI of a project without GitHub (§9, Local projects): the `checks` of its
 * `.codeden/project.json`, run on this computer in a checkout of their own, so neither the person's
 * folder nor an agent's worktree is in the way. One checkout per project is kept between runs, with
 * what its `setup` installed, and its runs go one after the other.
 *
 * What ran is remembered by the exact files it ran on (git's tree id), so the same files are never
 * checked twice: a change checked on top of the default branch is still checked once it merged.
 */

export interface LocalChecksDeps {
  store: LocalWorkStore;
  events: EventStore;
  runner: RunnerPort;
  exec: Exec;
  /** CodeDen's home: the checkouts are in `<home>/checks`. */
  home: string;
  /** A run finished, or couldn't go on. */
  onSettled: (projectId: string) => void;
  log?: (message: string) => void;
}

/** What to check, and for whom: a newer request of the same `asker` replaces an older one. */
export interface CheckRequest {
  asker: string;
  tree: string;
  /** Makes a commit of the tree, only when it is really checked. */
  commit: () => Promise<string>;
}

interface Running {
  request: CheckRequest;
  commands: string[];
  results: LocalCheckResult[];
  isCancelled: boolean;
}

/** How long the runner may take to answer beyond a command's own limit. */
const ANSWER_MS = 30_000;
const SETUP_MS = 15 * 60_000;

interface Command extends ProjectCheck {
  isSetup: boolean;
}

/** The commands of a run: what sets the checkout up, then the checks themselves. */
function commandsOf(project: Project): Command[] {
  const config = readProjectConfig(project.path);
  const checks = checksOf(config).map((c) => ({ ...c, isSetup: false }));
  if (checks.length === 0) return [];
  const timeoutSec = SETUP_MS / 1000;
  const setup = (config?.setup ?? []).map((command) => ({ command, timeoutSec, isSetup: true }));
  return [...setup, ...checks];
}

export class LocalChecks {
  private readonly running = new Map<string, Running>();
  private readonly waiting = new Map<string, CheckRequest[]>();
  /** Why the last try to check a tree didn't get as far as a result. */
  private readonly problems = new Map<string, { tree: string; message: string }>();

  constructor(private readonly deps: LocalChecksDeps) {}

  /** The commands that check a project's changes; none: changes merge on their review alone. */
  commands(project: Project): string[] {
    return checksOf(readProjectConfig(project.path)).map((c) => c.command);
  }

  /** Checks nobody ran yet: they wait, or there are none. */
  expected(project: Project): GithubChecksSummary {
    const commands = commandsOf(project).map((c) => c.command);
    return commands.length > 0 ? summary(commands, [], null) : EMPTY_CHECKS;
  }

  /** What is known about a tree, without starting anything. */
  state(project: Project, tree: string): GithubChecksSummary {
    const commands = commandsOf(project).map((c) => c.command);
    if (commands.length === 0) return EMPTY_CHECKS;
    const run = this.finished(project.id, tree, commands);
    if (run) return summary(run.commands, run.results, null);
    const now = this.running.get(project.id);
    const current = now?.request.tree === tree ? now : null;
    return summary(commands, current?.results ?? [], current ? current.results.length : null);
  }

  /** The finished run of a tree with the project's commands as they are now. */
  private finished(projectId: string, tree: string, commands: string[]): LocalCheckRun | undefined {
    const run = this.deps.store.checkRun(projectId, tree);
    return run && run.commands.join("\0") === commands.join("\0") ? run : undefined;
  }

  /** The results of a tree's run, for its output; null when it wasn't checked. */
  results(project: Project, tree: string): LocalCheckResult[] | null {
    const commands = commandsOf(project).map((c) => c.command);
    return this.finished(project.id, tree, commands)?.results ?? null;
  }

  /** Why a tree couldn't be checked the last time; null when nothing went wrong. */
  problem(projectId: string, tree: string): string | null {
    const last = this.problems.get(projectId);
    return last?.tree === tree ? last.message : null;
  }

  /** Check a tree unless it was checked, is being checked or waits for it already. */
  request(project: Project, request: CheckRequest): void {
    const commands = commandsOf(project).map((c) => c.command);
    if (commands.length === 0 || this.finished(project.id, request.tree, commands)) return;
    const { id } = project;
    const now = this.running.get(id);
    if (now?.request.tree === request.tree && !now.isCancelled) return;
    // What the asker wanted checked before is no longer what it would merge.
    if (now?.request.asker === request.asker) this.cancel(id, now);
    const others = (this.waiting.get(id) ?? []).filter((r) => r.asker !== request.asker);
    this.waiting.set(id, [...others, request]);
    this.next(project);
  }

  /** Nothing more is checked for this asker (its change was merged or closed). */
  forget(projectId: string, asker: string): void {
    const now = this.running.get(projectId);
    if (now?.request.asker === asker) this.cancel(projectId, now);
    const left = (this.waiting.get(projectId) ?? []).filter((r) => r.asker !== asker);
    this.waiting.set(projectId, left);
  }

  /** The project's checkout goes, with everything in it. */
  async dispose(project: Project): Promise<void> {
    this.waiting.delete(project.id);
    const now = this.running.get(project.id);
    if (now) this.cancel(project.id, now);
    const folder = this.folderOf(project.id);
    if (!existsSync(folder)) return;
    await runGit(this.deps.exec, project.path, ["worktree", "remove", "--force", folder], {
      timeoutMs: 120_000,
    });
  }

  private cancel(projectId: string, now: Running): void {
    now.isCancelled = true;
    this.deps.runner
      .request({ name: "check.cancel", sessionId: sessionOf(projectId) }, ANSWER_MS)
      .catch(() => {});
  }

  private folderOf(projectId: string): string {
    return join(this.deps.home, "checks", projectId);
  }

  private next(project: Project): void {
    const { id } = project;
    if (this.running.has(id)) return;
    const [request, ...rest] = this.waiting.get(id) ?? [];
    if (!request) return;
    this.waiting.set(id, rest);
    const checks = commandsOf(project);
    const now: Running = {
      request,
      commands: checks.map((c) => c.command),
      results: [],
      isCancelled: false,
    };
    this.running.set(id, now);
    void this.run(project, now, checks)
      .then(
        () => {
          if (this.problems.get(id)?.tree === request.tree) this.problems.delete(id);
        },
        (error: unknown) => {
          if (now.isCancelled) return;
          const message = errorMessage(error);
          this.problems.set(id, { tree: request.tree, message });
          this.deps.log?.(`local checks: ${project.name}: ${message}`);
        },
      )
      .finally(() => {
        this.running.delete(id);
        this.next(project);
        if (!now.isCancelled) this.deps.onSettled(id);
      });
  }

  private async run(project: Project, now: Running, checks: Command[]): Promise<void> {
    const startedAt = new Date().toISOString();
    const cwd = await this.checkOut(project, await now.request.commit());
    for (const check of checks) {
      if (now.isCancelled) return;
      const timeoutMs = checkTimeoutMs(check);
      const ended = await this.deps.runner.request(
        {
          name: "check.run",
          sessionId: sessionOf(project.id),
          cwd,
          command: check.command,
          timeoutMs,
          ciEnv: project.agentCiEnv,
        },
        timeoutMs + ANSWER_MS,
      );
      if (now.isCancelled || ended.cancelled) {
        now.isCancelled = true;
        return;
      }
      const passed = ended.exitCode === 0 && !ended.timedOut;
      now.results.push({
        command: check.command,
        passed,
        timedOut: ended.timedOut,
        exitCode: ended.exitCode,
        durationMs: ended.durationMs,
        output: ended.output.slice(-LOCAL_CHECK_OUTPUT_KEPT),
      });
      // Without its setup, everything after it fails for that reason alone.
      if (!passed && check.isSetup) break;
    }
    const run: LocalCheckRun = {
      projectId: project.id,
      tree: now.request.tree,
      commands: now.commands,
      state: now.results.every((r) => r.passed) ? "success" : "failure",
      results: now.results,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    this.deps.events.append([{ type: "local.checks.finished", sessionId: null, payload: { run } }]);
  }

  /** The project's own checkout, at this commit, without what an earlier run left in it. */
  private async checkOut(project: Project, commit: string): Promise<string> {
    const { exec } = this.deps;
    const folder = this.folderOf(project.id);
    const long = { timeoutMs: 10 * 60_000 };
    if (!existsSync(join(folder, ".git"))) {
      await mkdir(dirname(folder), { recursive: true });
      // Git still lists one whose folder was deleted by hand.
      await git(exec, project.path, ["worktree", "prune"]);
      await git(
        exec,
        project.path,
        ["worktree", "add", "--force", "--detach", folder, commit],
        long,
      );
      return folder;
    }
    await git(exec, folder, ["reset", "--quiet", "--hard"], long);
    // Ignored files stay: installed dependencies are what makes the next run quick.
    await git(exec, folder, ["clean", "--quiet", "-fd"], long);
    await git(exec, folder, ["checkout", "--quiet", "--detach", commit], long);
    return folder;
  }
}

/** The runner runs one check at a time for each id. */
const sessionOf = (projectId: string) => `checks-${projectId}`;

/** A run as the checks of a pull request; `at` is the command under way, null when none is. */
function summary(
  commands: readonly string[],
  results: readonly LocalCheckResult[],
  at: number | null,
): GithubChecksSummary {
  const failed = results.filter((r) => !r.passed).length;
  const isOver = results.length === commands.length || (at === null && failed > 0);
  const checks = commands.map((name, n) => {
    const result = results[n];
    return {
      name,
      status: result ? "completed" : n === at ? "in_progress" : isOver ? "completed" : "queued",
      conclusion: result
        ? result.passed
          ? "success"
          : result.timedOut
            ? "timed_out"
            : "failure"
        : isOver
          ? "skipped"
          : null,
      url: null,
    };
  });
  const passed = results.length - failed;
  return {
    state: isOver ? (failed > 0 ? "failure" : "success") : "pending",
    total: commands.length,
    passed,
    failed,
    pending: isOver ? 0 : commands.length - results.length,
    checks,
  };
}
