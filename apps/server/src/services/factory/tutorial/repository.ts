import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { TUTORIAL_MOVED_ON, type Tutorial } from "@codeden/contracts";
import { conflict, errorMessage, ServiceError } from "../../errors";
import type { ProjectService } from "../../projects/project-service";
import { gitLine } from "../setup-git";
import type { FactorySetupService } from "../setup-guide";
import { onGithub } from "./facts";
import { moved, problem, projectOf } from "./machine";
import { hasCommit, type OnGithub } from "./on-github";
import type { ReadinessDeps } from "./readiness";

/**
 * The tutorial's repository (§13): exactly the one that was agreed to, or the one the project was
 * connected to meanwhile. It counts as there only once GitHub has the app in it.
 */
export interface RepositoryStepDeps {
  setup: Pick<FactorySetupService, "proposeRepository" | "createAgreed">;
  projects: Pick<ProjectService, "get">;
  github: OnGithub;
  readiness: Pick<ReadinessDeps, "exec">;
  now?: () => Date;
}

/** Another name for the repository when the first one is taken, tried this often. */
const NAME_TRIES = 9;

export class RepositoryStep {
  constructor(private readonly deps: RepositoryStepDeps) {}

  /** Works out exactly what would be created. Asks nobody and creates nothing. */
  async propose(
    t: Tutorial,
    { name, visibility }: { name?: string; visibility?: "private" | "public" },
  ): Promise<Tutorial> {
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
        const code = error instanceof ServiceError ? error.code : null;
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
      const code = error instanceof ServiceError ? error.code : null;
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
      throw error;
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
