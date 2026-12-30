import { type RepositoryProposal, StartedRepository } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { factoryRepositories } from "../../db/schema-factory";
import type { EventStore } from "../../events/store";

/** The repository started for each project, read from its projection and written as events. */
export class StartedRepositories {
  constructor(
    private readonly db: Db,
    private readonly events: EventStore,
  ) {}

  /** The one there is still something to finish on. */
  find(projectId: string): StartedRepository | null {
    const at = eq(factoryRepositories.projectId, projectId);
    const row = this.db.select().from(factoryRepositories).where(at).get();
    const started = row && StartedRepository.parse(row.repository);
    return started && !started.settledAt ? started : null;
  }

  start({ projectId, owner, name, visibility }: RepositoryProposal): StartedRepository {
    const startedAt = new Date().toISOString();
    return this.save({
      ...{ projectId, owner, name, visibility, startedAt },
      githubId: null,
      settledAt: null,
    });
  }

  /** GitHub made it, under this id of its own. */
  made(projectId: string, githubId: number | undefined): void {
    const started = this.find(projectId);
    if (started) this.save({ ...started, githubId: githubId ?? null });
  }

  /** Nothing is left to finish on it. */
  settle(projectId: string): void {
    const started = this.find(projectId);
    if (started) this.save({ ...started, settledAt: new Date().toISOString() });
  }

  private save(repository: StartedRepository): StartedRepository {
    this.events.append([
      { type: "factory.repository.updated", sessionId: null, payload: { repository } },
    ]);
    return repository;
  }
}
