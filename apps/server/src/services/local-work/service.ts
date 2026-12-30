import {
  type GithubPr,
  isLocalGitProject,
  isLocalWorkUrl,
  type LocalCheckResult,
  type Project,
  type Session,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import type { ArtifactService } from "../artifacts";
import { badRequest, errorMessage } from "../errors";
import type { Exec } from "../exec";
import {
  type AttachEvidenceInput,
  type AttachEvidenceResult,
  readEvidence,
} from "../github/attach";
import { evidenceComment, evidenceFileNames } from "../github/evidence";
import { GithubStore } from "../github/store";
import type { ProjectService } from "../projects/project-service";
import type { RunnerDeps } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import { LocalChanges } from "./changes";
import { LocalChecks } from "./checks";
import { gitTooOld, LocalGit } from "./git";
import { LocalItems } from "./items";
import { LocalMerges } from "./merge";
import { LocalWorkStore } from "./store";

export interface LocalWorkDeps extends RunnerDeps {
  db: Db;
  events: EventStore;
  projects: Pick<ProjectService, "get">;
  repo: SessionRepo;
  artifacts: ArtifactService;
  exec: Exec;
  home: string;
  log?: (message: string) => void;
}

/** The images CodeDen shows in place; any other file is a download. */
const MEDIA: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * Work kept on this computer (§9, Local projects): work items, changes, their checks and merges for
 * a project without a GitHub repository. `GithubService` answers for these projects through it, so
 * every tool, route and screen has one place to ask; `LocalFactoryPort` is what the factory uses.
 */
export class LocalWork {
  readonly rows: GithubStore;
  readonly store: LocalWorkStore;
  readonly git: LocalGit;
  readonly items: LocalItems;
  readonly checks: LocalChecks;
  readonly changes: LocalChanges;
  readonly merges: LocalMerges;
  private gitProblem: string | null = null;

  constructor(private readonly deps: LocalWorkDeps) {
    const { events, repo, exec, home, log } = deps;
    this.rows = new GithubStore(deps.db);
    this.store = new LocalWorkStore(deps.db);
    this.git = new LocalGit(exec);
    const { rows, store, git } = this;
    this.items = new LocalItems({ rows, store, events });
    this.checks = new LocalChecks({
      store,
      events,
      runner: deps.runner,
      exec,
      home,
      onSettled: (projectId) => void this.refresh(projectId),
      log,
    });
    const changes = {
      rows,
      store,
      events,
      repo,
      git,
      checks: this.checks,
      runner: deps.runner,
      runners: deps.runners,
    };
    this.changes = new LocalChanges(changes);
    this.merges = new LocalMerges(changes, this.changes, this.items);
    void this.lookAtGit();
  }

  /** Why nothing can be kept here, as last looked at (it looks again for the next time). */
  blockedBy(): string | null {
    void this.lookAtGit();
    return this.gitProblem;
  }

  private async lookAtGit(): Promise<void> {
    this.gitProblem = await gitTooOld(this.deps.exec).catch(() => null);
  }

  /** The project, when its work is kept here; null when it is on GitHub or has no git. */
  projectOf(projectId: string | null): Project | null {
    if (!projectId) return null;
    const project = this.deps.projects.get(projectId);
    return isLocalGitProject(project) ? project : null;
  }

  /** The open changes follow a check that finished. Never throws. */
  private async refresh(projectId: string): Promise<void> {
    try {
      const project = this.projectOf(projectId);
      if (project) await this.changes.refreshOpen(project);
    } catch (error) {
      this.deps.log?.(`local work: ${projectId}: ${errorMessage(error)}`);
    }
  }

  /** The changes still open. */
  openChanges(projectId: string): GithubPr[] {
    return this.rows.prs(projectId, "open").filter((p) => isLocalWorkUrl(p.url));
  }

  /** How the last run of a change's checks went, with the end of their output. */
  async checkResults(project: Project, number: number): Promise<LocalCheckResult[]> {
    const { tree } = await this.changes.look(project, this.changes.get(project.id, number));
    return (tree && this.checks.results(project, tree)) || [];
  }

  /** `attach_evidence`: files become CodeDen's own artifacts, shown in a comment. */
  async attachEvidence(
    project: Project,
    session: Session,
    input: AttachEvidenceInput,
  ): Promise<AttachEvidenceResult> {
    const { artifacts, home } = this.deps;
    const own = session.pr
      ? { kind: "pr" as const, number: session.pr.number }
      : session.issue && { kind: "issue" as const, number: session.issue.number };
    const target = input.target ?? own;
    if (!target)
      throw badRequest("This session has no pull request or issue yet; pass target", "no_target");
    const files = await readEvidence(session, artifacts, input.files ?? [], home);
    if (files.length === 0 && !input.summary && !input.testOutput) {
      throw badRequest("Pass files, a summary or test output");
    }
    const names = evidenceFileNames(files.map((f) => f.name));
    const published = files.map((file, n) => {
      const name = names[n] ?? file.name;
      const image = MEDIA[name.slice(name.lastIndexOf(".")).toLowerCase()];
      const { id } = artifacts.save({
        bytes: file.bytes,
        name,
        mediaType: image ?? "application/octet-stream",
        kind: "evidence",
        projectId: project.id,
        sessionId: session.id,
      });
      return {
        name,
        path: id,
        url: `/api/artifacts/${id}`,
        isImage: image !== undefined,
        caption: file.caption,
      };
    });
    const body = evidenceComment({
      files: published,
      summary: input.summary,
      testOutput: input.testOutput,
      sessionLabel: `CodeDen session ${session.title ? `${session.title} ` : ""}(\`${session.id}\`)`,
    });
    const comment = this.items.comment(project.id, target.number, body, "codeden");
    return {
      target,
      commentUrl: comment.url,
      commit: null,
      files: published.map(({ name, url }) => ({ name, url })),
    };
  }
}
