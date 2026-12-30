import {
  checksOf,
  type FactorySetupState,
  type FactorySetupStep,
  type GithubConnection,
  isFactoryMode,
  type Project,
  type VisionResponse,
} from "@codeden/contracts";
import type { Exec } from "../exec";
import type { GithubService } from "../github/github-service";
import { discover } from "../preview/plan";
import { readProjectConfig } from "../projects/project-config";
import type { ProjectRedetector } from "../projects/redetector";
import type { FactoryService } from "./factory-service";
import { type GitFacts, isCommitted, readGit, uncommittedFiles } from "./setup-git";

/** Where a project stands on its way to being a factory (`setup-guide.ts`). */

export interface SetupStateDeps {
  exec: Exec;
  redetector: Pick<ProjectRedetector, "refresh">;
  github: Pick<GithubService, "auth" | "connection">;
  factory: Pick<FactoryService, "vision">;
  /** Whether the repository `origin` points at has the project's commits. */
  isFilled: (project: Project, branch: string | null) => Promise<boolean>;
  /** The repository the person agreed to and that isn't finished yet, if any. */
  started: { find: (projectId: string) => unknown };
  /** Whether the global kill switch is on. */
  globalStop: () => boolean;
  /** The command that signs `gh` in, as the setup checklist runs it. */
  signInCommand: () => string;
}

/** The connection now: someone who just signed in isn't told to wait for a cached "no". */
export async function freshConnection(github: SetupStateDeps["github"]): Promise<GithubConnection> {
  const first = await github.connection();
  if (first.connected) return first;
  github.auth.invalidate();
  return github.connection();
}

/** Where the project stands and what is missing next, read fresh from its folder and GitHub. */
export async function readState(
  deps: SetupStateDeps,
  projectId: string,
): Promise<FactorySetupState> {
  // A checkout or a remote added since the last look counts, as with "Check again".
  const { project } = await deps.redetector.refresh(projectId);
  const [git, github, devServer] = await Promise.all([
    readGit(deps.exec, project.path),
    freshConnection(deps.github),
    devServerOf(project.path),
  ]);
  const vision = deps.factory.vision(projectId);
  const { isRepo, head } = git;
  const uncommitted = isRepo ? await uncommittedFiles(deps.exec, project.path) : 0;
  const committed =
    vision.exists && head !== null && (await isCommitted(deps.exec, project.path, vision.path));
  // An `origin` that never got the project's commits is a repository still to be filled.
  const connected =
    git.isRepo &&
    project.kind === "github" &&
    // GitHub can't be asked while nobody is signed in; the repository is what it was then.
    (await deps.isFilled(project, git.branch).catch(() => true));
  // GitHub is only waited for where the person chose it: the project is there, or on its way.
  const onGithub = project.kind === "github" || deps.started.find(projectId) !== null;
  const missing = missingSteps({ project, onGithub, connected, git, github, vision, committed });
  return {
    projectId,
    name: project.name,
    path: project.path,
    git: {
      isRepo: git.isRepo,
      branch: git.branch,
      commits: git.commits,
      uncommittedFiles: uncommitted,
      identity: git.identity,
    },
    github: {
      connected: github.connected,
      login: github.login,
      repository: repositoryOf(project),
      message: github.connected ? null : github.message,
      signInCommand: github.connected ? null : deps.signInCommand(),
    },
    vision: { exists: vision.exists, path: vision.path, committed },
    tracker: project.kind,
    checks: checksOf(readProjectConfig(project.path)).map((c) => c.command),
    mode: project.autonomyMode,
    dailyBudget: project.factoryLimits.dailyBudget,
    autoMerge: project.factoryLimits.autoMerge,
    stopped: project.killSwitch || deps.globalStop(),
    devServer,
    missing,
    next: missing[0] ?? null,
  };
}

/** `owner/name` of a project on GitHub, or of the repository its local work moves to. */
export const repositoryOf = (project: Project): string | null => {
  const at = project.kind === "github" ? project.github : project.pendingGithub;
  return at ? `${at.owner}/${at.repo}` : null;
};

async function devServerOf(path: string): Promise<FactorySetupState["devServer"]> {
  try {
    const { plan } = await discover(path);
    return { command: plan.command, port: plan.port };
  } catch {
    // No command configured and none to be found: the app is opened some other way.
    return null;
  }
}

function missingSteps(s: {
  project: Project;
  onGithub: boolean;
  connected: boolean;
  git: GitFacts;
  github: GithubConnection;
  vision: VisionResponse;
  committed: boolean;
}): FactorySetupStep[] {
  const commit = !s.connected && (s.git.commits === 0 || (s.vision.exists && !s.committed));
  const needed: Record<FactorySetupStep, boolean> = {
    vision: !s.vision.exists,
    git_identity: commit && !s.git.identity,
    commit,
    github_login: s.onGithub && !s.github.connected,
    repository: s.onGithub && !s.connected,
    mode: !isFactoryMode(s.project.autonomyMode),
  };
  return (Object.keys(needed) as FactorySetupStep[]).filter((step) => needed[step]);
}
