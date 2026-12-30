import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, RunnerCommand, Session } from "@codeden/contracts";
import { ArtifactService } from "../../src/services/artifacts";
import { ServiceError } from "../../src/services/errors";
import { runTool } from "../../src/services/exec";
import type { GithubService } from "../../src/services/github/github-service";
import { LocalFactoryPort } from "../../src/services/local-work/factory-port";
import { LocalMove } from "../../src/services/local-work/move";
import { LocalWork } from "../../src/services/local-work/service";
import { commitVisionWith } from "../../src/services/local-work/vision";
import type { RunnerPort } from "../../src/services/runner-port";
import { createFactoryEnv, type FactoryEnv } from "./factory-env";

/**
 * The check of every test project: it fails while a file says BROKEN, or while `one.txt` and
 * `two.txt` both changed (each change passes alone). Run by any system's shell.
 */
export const CHECK = "node check.mjs";
const CHECK_SCRIPT = `import { existsSync, readFileSync } from "node:fs";
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim() : "");
const text = ["one.txt", "two.txt", "guide.md"].map(read);
const clash = text[0] === "uno" && text[1] === "zwei";
if (text.includes("BROKEN") || clash) {
  console.log("It is broken");
  process.exit(1);
}
`;

export interface LocalEnv extends FactoryEnv {
  /** The project's folder: a real repository with `main` checked out. */
  app: string;
  work: LocalWork;
  /** Commands the checks ran, in order. */
  checked: string[];
  /** Checks started from now on don't finish before the function it returns is called. */
  holdChecks: () => () => void;
  /** GitHub's repositories and their default branch; null while one is empty. */
  branches: Record<string, string | null>;
  /** Issues created on GitHub by the move, in order; the first one is #3. */
  there: { title: string; body: string; labels: string[] }[];
  git: (...args: string[]) => string;
  /** Commit files on a branch of its own, in the session's worktree, as its agent would. */
  commitAs: (sessionId: string, branch: string, files: Record<string, string>) => Session;
}

/**
 * A factory on a project without GitHub: the real local backend over a real repository and
 * database, real check commands, and the scripted sessions of `createFactoryEnv`.
 */
export function createLocalEnv(): LocalEnv {
  let work: LocalWork | undefined;
  const checked: string[] = [];
  const there: LocalEnv["there"] = [];
  let held: Promise<void> | undefined;
  const holdChecks = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    return resolve;
  };
  const gone = () => new ServiceError(404, "github_not_found", "Not Found");
  const runner = {
    isConnected: () => true,
    request: async (command: RunnerCommand) => {
      if (command.name === "check.run") {
        checked.push(command.command);
        await held;
        const ran = spawnSync(command.command, {
          cwd: command.cwd,
          shell: true,
          encoding: "utf8",
        });
        const output = `${ran.stdout}${ran.stderr}`;
        return {
          exitCode: ran.status,
          timedOut: false,
          cancelled: false,
          durationMs: 1,
          output,
          truncated: false,
        };
      }
      if (command.name === "check.cancel") return { cancelled: false };
      if (command.name === "git.status") return { branch: null, ahead: 0, behind: 0, files: [] };
      throw new Error(`unexpected ${command.name}`);
    },
  } as unknown as RunnerPort;
  const github = {
    connection: async () => ({ connected: true, source: "gh", login: "ada", message: null }),
    sync: { soon: () => {} },
    client: {
      run: async (call: (o: unknown) => unknown) =>
        call({
          rest: {
            repos: {
              get: async ({ repo }: { repo: string }) => {
                if (!(repo in env.branches)) throw gone();
                return { data: { default_branch: env.branches[repo] ?? "main" } };
              },
              getBranch: async ({ repo }: { repo: string }) => {
                if (!env.branches[repo]) throw gone();
                return { data: { name: env.branches[repo] } };
              },
            },
            issues: {
              create: async (req: LocalEnv["there"][number]) => {
                // Numbers that were other items' here, as in a repository with issues of its own.
                const number = 2 + there.push(req);
                const html_url = `https://github.com/ada/app/issues/${number}`;
                const at = new Date().toISOString();
                const user = { login: "ada" };
                const rest = { user, state: "open", comments: 0, created_at: at, updated_at: at };
                return { data: { ...req, ...rest, number, html_url, closed_at: null } };
              },
            },
          },
        }),
    },
  } as unknown as GithubService;
  const env = createFactoryEnv({
    exec: runTool,
    parts: ({ dir, db, store, repo, projects, exec }) => {
      const artifacts = new ArtifactService(db.db, store, join(dir, "artifacts"));
      const deps = { db: db.db, events: store, projects, repo, artifacts, exec, home: dir, runner };
      const local = new LocalWork(deps);
      work = local;
      return {
        github: new LocalFactoryPort(local, commitVisionWith(exec, dir)),
        move: (items) =>
          new LocalMove({
            work: local,
            items,
            events: store,
            repo,
            github,
            exec,
            globalStop: () => false,
          }),
      };
    },
  }) as LocalEnv;
  const app = env.project.path;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", app, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  mkdirSync(join(app, ".codeden"), { recursive: true });
  writeFileSync(join(app, ".codeden/project.json"), JSON.stringify({ checks: [CHECK] }));
  writeFileSync(join(app, "check.mjs"), CHECK_SCRIPT);
  writeFileSync(join(app, "one.txt"), "one\n");
  writeFileSync(join(app, "two.txt"), "two\n");
  git("init", "--quiet", "--initial-branch=main");
  for (const [name, value] of [
    ["user.name", "Ada"],
    ["user.email", "ada@example.com"],
    ["core.autocrlf", "false"],
  ] as const)
    git("config", name, value);
  git("add", ".");
  git("commit", "--quiet", "-m", "Initial commit");
  const { github: _github, ...rest } = env.project as Extract<Project, { kind: "github" }>;
  env.project = { ...rest, kind: "local" };
  env.store.append([
    { type: "project.updated", sessionId: null, payload: { project: env.project } },
  ]);
  const commitAs: LocalEnv["commitAs"] = (sessionId, branch, files) => {
    const session = env.repo.get(sessionId);
    const cwd = session.worktreePath ?? "";
    const inTree = (...args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
    if (session.branch !== branch) git("worktree", "add", "--quiet", "-b", branch, cwd, "main");
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    inTree("add", ".");
    inTree("commit", "--quiet", "-m", `Work on ${branch}`);
    return env.repo.update(sessionId, (s) => ({ ...s, branch, cwd }));
  };
  const branches = { app: "main" };
  const own = { app, work: work as LocalWork, checked, holdChecks, branches, there, git, commitAs };
  return Object.assign(env, own);
}
