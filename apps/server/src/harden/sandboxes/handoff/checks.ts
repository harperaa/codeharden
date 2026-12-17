import { randomUUID } from "node:crypto";
import {
  type HardenHandoffLink,
  isCloudBackendId,
  type Project,
  type ProjectExecutionBackend,
  type Session,
} from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { errorMessage } from "../../../services/errors";
import { githubCloneUrl } from "../../../services/git-broker";
import { isRemoteRunner, type RunnerPort } from "../../../services/runner-port";
import { HardenPlacementsView } from "../placements";
import { HardenSessionPlaces } from "../session-place";
import { assertSignedIn } from "../sign-in/credentials";
import type { HardenSandboxService } from "../wrapper";

/**
 * What a handoff (phase C10) asks before it changes anything, and the names it shows: the target's
 * start checks, run with no side effect; where the session runs now; a place's label; the brokered
 * credential for a sandbox's push; the values the brief must not carry.
 */
export class HandoffChecks {
  readonly view: HardenPlacementsView;
  private readonly places: HardenSessionPlaces;

  constructor(
    private readonly deps: {
      sandboxes: HardenSandboxService;
      services: AppServices;
      cloneUrl?: (project: Project) => Promise<string | null>;
    },
  ) {
    this.view = new HardenPlacementsView(deps.sandboxes);
    this.places = new HardenSessionPlaces(deps.sandboxes, this.view);
  }

  /**
   * What the target's start would refuse, asked now with no side effect: the place as the picker
   * shows it (readiness, the GitHub rule, sign-in), the provider's sign-in for sandboxes, the
   * backend's status and spending cap, and `CloudSandboxes.admit` (its slot given back at once).
   */
  async precheck(
    source: Session,
    project: Project,
    to: ProjectExecutionBackend,
  ): Promise<string | null> {
    const { sandboxes } = this.deps;
    const place = await this.view.one(project, to, this.placementFor(source));
    if (!place) return `New sessions can't run on ${to} here`;
    if (!place.available) {
      const why = [place.reason, place.fix].filter(Boolean).join(". ");
      return why || `${place.label} can't be used now`;
    }
    try {
      if (to !== "local") {
        assertSignedIn(sandboxes.signIn, source.provider, this.providerInfo(source));
      }
    } catch (error) {
      return errorMessage(error);
    }
    if (!isCloudBackendId(to)) return null;
    const status = await sandboxes.cloud.status(to, project);
    if (!status.available) {
      return [status.reason, status.fix].filter(Boolean).join(". ") || `${to} can't be used now`;
    }
    const backend = await sandboxes.cloud.backend(to);
    if (!backend) return `New sessions can't run on ${to} here`;
    const key = `handoff-check-${randomUUID()}`;
    const gate = sandboxes.cloud.admit(backend, key);
    if (gate) return gate.reason;
    sandboxes.capacity.release(to, key);
    return null;
  }

  placementFor(source: Session) {
    const provider = this.providerInfo(source);
    return {
      role: "agent" as const,
      providerId: source.provider,
      ...(provider ? { provider } : {}),
    };
  }

  providerInfo(source: Session) {
    return this.deps.services.runner.providers().find((p) => p.id === source.provider);
  }

  project(source: Session): Project | null {
    if (!source.projectId) return null;
    try {
      return this.deps.services.projects.get(source.projectId);
    } catch {
      return null;
    }
  }

  /** Where the session runs now (its runner record), or will. */
  async current(source: Session, project: Project | null): Promise<ProjectExecutionBackend> {
    return (await this.places.place(source, project)).backend;
  }

  async label(backend: ProjectExecutionBackend): Promise<string> {
    if (backend === "local") return "this computer";
    if (backend === "docker") return "Docker";
    const cloud = isCloudBackendId(backend)
      ? await this.deps.sandboxes.cloud.backend(backend)
      : undefined;
    return cloud?.driver.label ?? backend;
  }

  async link(
    sessionId: string,
    backend: ProjectExecutionBackend,
    at: string,
  ): Promise<HardenHandoffLink> {
    const session = this.deps.services.sessionRepo.find(sessionId)?.session;
    const title = session ? (session.title ?? session.purpose) : null;
    return { sessionId, title, backend, label: await this.label(backend), at };
  }

  /** The brokered GitHub credential for this push only, for a runner in a sandbox (§9.2). */
  async credential(runner: RunnerPort, project: Project) {
    if (!isRemoteRunner(runner) || project.kind !== "github") return undefined;
    const url =
      (await this.deps.cloneUrl?.(project)) ??
      githubCloneUrl(project.github.owner, project.github.repo);
    if (!url.startsWith("https://github.com/")) return undefined;
    const token = (await this.deps.services.github.auth.token().catch(() => null))?.value;
    return token
      ? { scope: "https://github.com", username: "x-access-token", password: token }
      : undefined;
  }

  /**
   * Push the session's branch for the handoff, never forced. From a sandbox it is upstream's
   * `git.push`, which the push rule turns into `harden.git.push` (C6): a git folder that runs no
   * hook of the clone's. On this computer it is `harden.git.handoffPush`: the person's own git
   * setup, with no hook of the repository's (final review of the fixes, minor 7).
   */
  async push(runner: RunnerPort, project: Project, cwd: string, branch: string, ms: number) {
    if (!isRemoteRunner(runner)) {
      await runner.request({ name: "harden.git.handoffPush", cwd, branch, setUpstream: true }, ms);
      return;
    }
    const credential = await this.credential(runner, project);
    await runner.request(
      { name: "git.push", cwd, branch, setUpstream: true, ...(credential ? { credential } : {}) },
      ms,
    );
  }

  /** Every value the brief must not carry: the stored sandbox keys and the GitHub token. */
  async known(): Promise<string[]> {
    const github = await this.deps.services.github.auth.token().catch(() => null);
    return [
      ...(await this.deps.sandboxes.signIn.knownValues()),
      ...(github?.value ? [github.value] : []),
    ];
  }
}
