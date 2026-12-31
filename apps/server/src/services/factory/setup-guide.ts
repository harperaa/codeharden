import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type CreateRepositoryResult,
  type FactorySetupState,
  type ModelPrice,
  type Project,
  RepositoryProposal,
  type RepositoryVisibility,
  type SwitchModeResult,
} from "@codeden/contracts";
import { HardenSetupCi } from "../../harden/factory-setup-ci";
import { conflict } from "../errors";
import { GithubNotConnectedError } from "../github/client";
import type { GithubService } from "../github/github-service";
import { redactUrls } from "../projects/detect";
import { type ProjectService, slugify } from "../projects/project-service";
import type { FactoryService } from "./factory-service";
import type { AskingTurn } from "./setup-agreement";
import { createApp, GITIGNORE, type NewAppDeps, type NewAppRequest } from "./setup-app";
import { borrow, removeLeftovers } from "./setup-borrow";
import { commitFiles } from "./setup-commit";
import {
  countCommits,
  initRepository,
  isCommitted,
  knowsOrigin,
  readGit,
  readOrigin,
  refuseIncomplete,
  refuseLinkedWorktree,
  refuseUnfit,
} from "./setup-git";
import { type ModeRequest, SetupMode } from "./setup-mode";
import { type Published, SetupRepository, type SetupRepositoryDeps } from "./setup-repository";
import { readOutgoing } from "./setup-secrets";
import { freshConnection, readState, repositoryOf, type SetupStateDeps } from "./setup-state";
import {
  SetupVision,
  type VisionChange,
  type VisionRequest,
  type VisionUpdate,
} from "./setup-vision";

export { visionVersion } from "./setup-vision";

/**
 * Setting a project up as a software or dark factory (§10.1), from an empty folder to a running
 * loop: its state in one read, the vision, the first commit, the GitHub repository and the mode.
 * The orchestrator and the project managers call it through their setup tools and the UI may call
 * it directly; each step goes through the service that already owns it. The tools check whose turn
 * it is; what an agent's word is not enough for (a repository, what works, merges or spends by
 * itself, and any change to the vision) the person is asked here (`setup-agreement.ts`).
 */

export interface FactorySetupDeps
  extends Omit<SetupRepositoryDeps, "auth" | "client" | "login">,
    Omit<SetupStateDeps, "github" | "factory" | "isFilled" | "started">,
    Omit<NewAppDeps, "projects"> {
  projects: ProjectService;
  github: Pick<GithubService, "auth" | "client" | "connection">;
  factory: Pick<FactoryService, "ctx" | "vision" | "putVision" | "setMode">;
  /** The user's own model prices. */
  prices: () => ModelPrice[];
}

export class FactorySetupService {
  private readonly repository: SetupRepository;
  private readonly mode: SetupMode;
  private readonly vision: SetupVision;
  /** CodeHarden: a factory that requires CI in a project that has none. */
  readonly ci: HardenSetupCi;

  constructor(private readonly deps: FactorySetupDeps) {
    this.repository = new SetupRepository({
      exec: deps.exec,
      home: deps.home,
      auth: deps.github.auth,
      client: deps.github.client,
      login: () => this.login(),
      started: deps.started,
      questions: deps.questions,
      question: deps.question,
    });
    // What a server that ended in the middle of something left.
    removeLeftovers(deps.home);
    this.mode = new SetupMode(deps);
    this.vision = new SetupVision(deps);
    this.ci = new HardenSetupCi(deps);
  }

  /** Where the project stands and what is missing next, read fresh from its folder and GitHub. */
  state(projectId: string): Promise<FactorySetupState> {
    const isFilled = this.isFilled.bind(this);
    return readState({ ...this.deps, isFilled }, projectId);
  }

  /** A new app in a folder of its own, added as a project (`setup-app.ts`). */
  createApp(req: NewAppRequest): Promise<Project> {
    return createApp(this.deps, req);
  }

  /**
   * Save a vision the person decided on themselves, on a page of CodeDen's (the tutorial). One that
   * exists is their document: `basedOn` must name the version that was read (`visionVersion`), so
   * changes they made since are never written over. In a GitHub project the save also opens or
   * updates the `codeden/vision` pull request, as the editor does.
   */
  writeVision(projectId: string, req: VisionRequest): Promise<VisionUpdate> {
    return this.vision.write(projectId, req);
  }

  /**
   * The same for an agent. Every change waits for the person's own yes to exactly that text
   * (`setup-vision.ts`, `harden/vision-ask.ts`).
   */
  changeVision(
    projectId: string,
    req: VisionRequest,
    turn: AskingTurn,
    signal?: AbortSignal,
  ): Promise<VisionChange> {
    return this.vision.change(projectId, req, turn, signal);
  }

  /**
   * The first commit, of everything in the folder git doesn't ignore. A project that has commits
   * gets only its vision file committed, before it is on GitHub; there a pull request does that.
   */
  async commit(projectId: string): Promise<{ commit: string; files: string[]; message: string }> {
    const { project } = await this.deps.redetector.refresh(projectId);
    const { exec, home } = this.deps;
    const git = await readGit(exec, project.path);
    if (git.head === null) {
      if (!git.isRepo) await initRepository(exec, project.path);
      const ignore = join(project.path, ".gitignore");
      if (!existsSync(ignore)) writeFileSync(ignore, GITIGNORE);
      const message = "Initial commit";
      const made = await commitFiles(exec, project.path, { message, home });
      await this.deps.redetector.refresh(projectId);
      return { ...made, message };
    }
    const vision = this.deps.factory.vision(projectId);
    if (!vision.exists || (await isCommitted(exec, project.path, vision.path))) {
      throw conflict("The project has commits already; there is nothing to add", "committed");
    }
    if (project.kind === "github") {
      throw conflict(
        "This project is on GitHub, where the vision is committed through the pull request that saving it opens",
        "github_project",
      );
    }
    const message = "docs: add the project vision";
    const made = await commitFiles(exec, project.path, { message, home, only: vision.path });
    return { ...made, message };
  }

  /**
   * Work out exactly what creating the repository would do, and refuse what can't go ahead: no
   * commit, a remote already there, GitHub not connected, a name taken, files that look like
   * secrets. Nothing is created and nobody is asked yet. `connected` says that the project is on
   * GitHub with its commits there; one whose push was cut off isn't, and its proposal is to finish
   * the same repository.
   */
  proposeRepository(
    projectId: string,
    req: { name?: string; owner?: string; visibility: RepositoryVisibility },
  ): Promise<RepositoryProposal> {
    return this.repository.propose(projectId, async () => {
      const { project } = await this.deps.redetector.refresh(projectId);
      const { exec, home } = this.deps;
      const dir = project.path;
      const [git, origin] = await Promise.all([readGit(exec, dir), readOrigin(exec, dir)]);
      const at = project.kind === "github" ? project.github : null;
      if (at) await this.refuseConnected(project, git.branch, req);
      if (!git.head) {
        throw conflict("Make the first commit before creating the repository", "no_commits");
      }
      if (!git.branch) {
        throw conflict("Check out a branch first: git has a detached HEAD", "no_branch");
      }
      if (origin && !at) {
        throw conflict(
          `The project has a remote already (${redactUrls(origin)}), so no repository is created over it`,
          "remote_exists",
        );
      }
      await refuseLinkedWorktree(exec, dir);
      const { head } = git;
      await refuseUnfit(exec, dir);
      const { files, commits } = await borrow(exec, dir, home, async (own) => {
        await refuseIncomplete(own.exec, own.dir, head);
        const outgoing = await readOutgoing(own, { exec, dir }, head, home);
        return { ...outgoing, commits: await countCommits(own.exec, own.dir, head) };
      });
      // Without another name it is about the one that was started.
      const started = at ? null : this.deps.started.find(projectId);
      const { data: proposal } = RepositoryProposal.safeParse({
        projectId,
        owner: req.owner ?? at?.owner ?? started?.owner ?? (await this.login()),
        name: req.name ?? at?.repo ?? started?.name ?? slugify(basename(dir)),
        visibility: req.visibility,
        branch: git.branch,
        commit: git.head,
        commits,
        files: files.length,
      });
      if (!proposal) {
        throw conflict(
          "The project's `origin` isn't a repository GitHub can have. Nothing was created or pushed.",
          "remote_exists",
        );
      }
      await this.repository.assertCanGo(proposal, dir);
      return proposal;
    });
  }

  /** Whether the repository `origin` points at has the project's branch, or anything from here. */
  private async isFilled(project: Project, branch: string | null): Promise<boolean> {
    if (project.kind !== "github") return false;
    if (await knowsOrigin(this.deps.exec, project.path)) return true;
    return branch !== null && this.repository.hasBranch(project.github, branch);
  }

  /** A project on GitHub needs no repository, unless its `origin` never got any of its commits. */
  private async refuseConnected(
    project: Project,
    branch: string | null,
    req: { name?: string; owner?: string },
  ): Promise<void> {
    if (project.kind !== "github") return;
    const { owner, repo } = project.github;
    const asked = `${req.owner ?? owner}/${req.name ?? repo}`.toLowerCase();
    const unfinished =
      branch !== null &&
      asked === `${owner}/${repo}`.toLowerCase() &&
      !(await this.isFilled(project, branch));
    if (unfinished) return;
    throw conflict(`${project.name} is on GitHub already: ${repositoryOf(project)}`, "connected");
  }

  /**
   * Create the repository a person agreed to in CodeDen's own page (the tutorial, §13), which
   * showed them this proposal and sent back all of it. What would be created is worked out again
   * here, and anything that differs from what they saw (another commit, name, owner or
   * visibility) is refused. Sent again after it was cut off, it finishes the same repository. Only
   * the page's route calls this: no agent's tool does.
   */
  async createAgreed(
    agreed: RepositoryProposal,
  ): Promise<Extract<CreateRepositoryResult, { status: "created" }>> {
    const { projectId, name, owner, visibility } = agreed;
    const proposal = await this.proposeRepository(projectId, { name, owner, visibility });
    if (!isDeepStrictEqual(proposal, agreed)) {
      throw conflict(
        "The project changed since you were asked, so nothing was created. Look at what would be created now, and answer again.",
        "proposal_changed",
      );
    }
    const project = this.deps.projects.get(projectId);
    return this.connected(proposal, await this.repository.agreedInPerson(proposal, project));
  }

  /**
   * For an agent: work out the repository, ask the person about exactly that and, only on their
   * own yes, create it and push. `turn` is the turn whose chat shows the question.
   */
  async requestRepository(
    projectId: string,
    req: { name?: string; owner?: string; visibility: RepositoryVisibility },
    turn: AskingTurn,
    signal?: AbortSignal,
  ): Promise<CreateRepositoryResult> {
    const proposal = await this.proposeRepository(projectId, req);
    const project = this.deps.projects.get(projectId);
    const decided = await this.repository.ask(proposal, project, turn, signal);
    return decided.status === "done" ? this.connected(proposal, decided.value) : decided;
  }

  /** GitHub has the agreed commit and the project its remote: its issues and pull requests sync. */
  private async connected(
    proposal: RepositoryProposal,
    { url, isNew }: Published,
  ): Promise<Extract<CreateRepositoryResult, { status: "created" }>> {
    await this.deps.redetector.refresh(proposal.projectId);
    return {
      status: "created",
      isNew,
      repository: `${proposal.owner}/${proposal.name}`,
      url,
      visibility: proposal.visibility,
      branch: proposal.branch,
      commits: proposal.commits,
    };
  }

  /**
   * Switch the autonomy mode, auto-merge or the daily budget. Whatever lets the factory do more by
   * itself waits for the person's own yes to exactly that (`setup-mode.ts`).
   */
  switchMode(
    projectId: string,
    req: ModeRequest,
    turn: AskingTurn,
    signal?: AbortSignal,
    hardenNamed = false,
  ): Promise<SwitchModeResult> {
    return this.mode.switch(projectId, req, turn, signal, hardenNamed);
  }

  private async login(): Promise<string> {
    const { connected, login, message } = await freshConnection(this.deps.github);
    if (!connected || !login) throw new GithubNotConnectedError(message ?? undefined);
    return login;
  }
}
