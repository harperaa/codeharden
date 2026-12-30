import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { TUTORIAL_MOVED_ON, type Tutorial } from "@codeden/contracts";
import { conflict, errorMessage, ServiceError } from "../../errors";
import { gitTooOld } from "../../local-work/git";
import type { ProjectService } from "../../projects/project-service";
import { gitLine } from "../setup-git";
import type { FactorySetupService } from "../setup-guide";
import { onGithub } from "./facts";
import { moved, problem, projectOf } from "./machine";
import { hasCommit, type OnGithub } from "./on-github";
import { type ReadinessDeps, signInToGithub } from "./readiness";

/**
 * Where the tutorial's app is kept (§13), which is the person's choice. On GitHub it is exactly the
 * repository that was agreed to, or the one the project was connected to meanwhile, and it counts as
 * there only once GitHub has the app in it. Or on this computer, which needs nothing there.
 */
export interface RepositoryStepDeps {
  setup: Pick<FactorySetupService, "proposeRepository" | "createAgreed">;
  projects: Pick<ProjectService, "get">;
  github: OnGithub;
  readiness: Pick<ReadinessDeps, "exec" | "setup" | "github" | "signInCommand">;
  now?: () => Date;
}

/** Another name for the repository when the first one is taken, tried this often. */
const NAME_TRIES = 9;

interface Wanted {
  name?: string;
  visibility?: "private" | "public";
}

const codeOf = (error: unknown) => (error instanceof ServiceError ? error.code : null);

export class RepositoryStep {
  constructor(private readonly deps: RepositoryStepDeps) {}

  /**
   * The choice, with what GitHub would get where that can be said. Whatever is in the way of it,
   * such as nobody being signed in, matters only once they choose GitHub (`want`).
   */
  offer(t: Tutorial): Promise<Tutorial> {
    return this.propose(t, {}).catch(() => ({ ...t, proposal: null }));
  }

  /** They want it on GitHub: what would be created there, or the sign-in that is missing first. */
  async want(t: Tutorial, wanted: Wanted, { fresh }: { fresh: boolean }): Promise<Tutorial> {
    const asked = { ...t, problem: null };
    try {
      return await this.propose(asked, wanted);
    } catch (error) {
      return this.signInFirst(asked, error, fresh);
    }
  }

  /** Nobody is signed in to GitHub: that is what stands in the way. Anything else is an error. */
  private async signInFirst(t: Tutorial, error: unknown, fresh: boolean): Promise<Tutorial> {
    if (codeOf(error) !== "github_not_connected") throw error;
    return { ...t, problem: await signInToGithub(this.deps.readiness, { fresh }) };
  }

  /** The app stays on this computer. Nothing is created anywhere, and GitHub can come later. */
  async keepHere(t: Tutorial): Promise<Tutorial> {
    if (onGithub(this.deps.projects.get(projectOf(t)))) return this.isThere(t);
    await this.assertGitFits();
    return moved(t, this.now(), [{ kind: "kept_local" }], { step: "switch_on" });
  }

  /** Said here, where GitHub is still an answer, and not by the first change that can't merge. */
  private async assertGitFits(): Promise<void> {
    const problem = await gitTooOld(this.deps.readiness.exec);
    if (!problem) return;
    throw conflict(
      `It can't stay on this computer yet: ${problem}. Update Git and choose again, or put it on GitHub.`,
      "git_too_old",
    );
  }

  /** Works out exactly what would be created. Asks nobody and creates nothing. */
  private async propose(t: Tutorial, { name, visibility }: Wanted): Promise<Tutorial> {
    const projectId = projectOf(t);
    const wanted = {
      name: name ?? t.proposal?.name ?? basename(t.offer.folder),
      visibility: visibility ?? t.proposal?.visibility ?? ("private" as const),
    };
    for (let n = 1; ; n++) {
      try {
        const tried = n === 1 ? wanted.name : `${wanted.name}-${n}`;
        const proposal = await this.deps.setup.proposeRepository(projectId, {
          ...wanted,
          name: tried,
        });
        return { ...t, proposal };
      } catch (error) {
        const code = codeOf(error);
        if (code === "connected") return this.isThere(t);
        // A name the person chose is theirs to change.
        if (code !== "repository_exists" || name || n === NAME_TRIES) throw error;
      }
    }
  }

  /** Their yes to exactly this repository. */
  async create(t: Tutorial, agreed: NonNullable<Tutorial["proposal"]>): Promise<Tutorial> {
    if (!isDeepStrictEqual(agreed, t.proposal)) {
      throw conflict(
        "What would be created changed since you were asked, so nothing was created.",
        TUTORIAL_MOVED_ON,
      );
    }
    const { name, visibility } = agreed;
    try {
      const { repository, url } = await this.deps.setup.createAgreed(agreed);
      return this.created(t, { repository, url, visibility });
    } catch (error) {
      const code = codeOf(error);
      if (code === "connected") {
        const there = onGithub(this.deps.projects.get(agreed.projectId));
        const isIt = there?.repository.toLowerCase() === `${agreed.owner}/${name}`.toLowerCase();
        if (!there || !isIt) return this.isThere(t);
        // The server stopped right after the push, or someone else has filled it.
        if (await hasCommit(this.deps.github, agreed.projectId, agreed))
          return this.created(t, { ...there, visibility });
        return { ...this.isThere(t), problem: problem("setup", notThere(there.repository)) };
      }
      // Shown again as it would be created now.
      if (code === "proposal_changed") {
        const next = await this.propose(t, { name, visibility });
        return { ...next, problem: problem("setup", errorMessage(error)) };
      }
      return this.signInFirst(t, error, false);
    }
  }

  /** Connected in the full app meanwhile. Working there is another question than creating one. */
  private isThere(t: Tutorial): Tutorial {
    const connected = onGithub(this.deps.projects.get(projectOf(t)));
    return { ...t, connected, proposal: null, problem: null };
  }

  /** Their yes to the repository the project has, if it still has that one. */
  async use(t: Tutorial, repository: string): Promise<Tutorial> {
    const there = onGithub(this.deps.projects.get(projectOf(t)));
    if (there?.repository !== repository) return this.isThere(t);
    await this.assertAppIsThere(t, repository);
    return moved(t, this.now(), [{ kind: "repository_connected", ...there }], {
      step: "switch_on",
    });
  }

  /** The factory works from what is on GitHub: over an empty repository it would do nothing. */
  private async assertAppIsThere(t: Tutorial, repository: string): Promise<void> {
    const { id, path } = this.deps.projects.get(projectOf(t));
    const commit = await gitLine(this.deps.readiness.exec, path, ["rev-parse", "HEAD"]);
    const branch = this.deps.github.githubRepo(id).defaultBranch;
    if (!commit || !(await hasCommit(this.deps.github, id, { commit, branch })))
      throw conflict(notThere(repository), "app_not_there");
  }

  private created(
    t: Tutorial,
    made: { repository: string; url: string; visibility: "private" | "public" },
  ): Tutorial {
    return moved(t, this.now(), [{ kind: "repository_created", ...made }], { step: "switch_on" });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

const notThere = (repository: string) =>
  `${repository} is on GitHub, but this app isn't in it yet, as it is here. Try again once it is, or start over with a new one.`;
