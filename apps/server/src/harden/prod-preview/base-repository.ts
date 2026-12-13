import { join } from "node:path";
import { Project } from "@codeden/contracts";
import { and, asc, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";
import { readJsonFile, writeJsonFile } from "../../json-file";
import type { ConfirmRequest } from "./confirm";
import { type RecordedRepository, recordedRepository } from "./git-facts";

/**
 * Which GitHub repository Prod preview reads a project's base from
 * (`docs/codeharden-prod-preview.md`, "Where the base comes from"). The project's record follows
 * its folder's `origin` when the app checks the project again (at its start, or a person's "Check
 * again"), and an agent can point `origin` elsewhere. So the base is read only from the repository
 * the project was first recorded with, or one a person confirmed on this computer, in a dialog of
 * the operating system's, after the record changed. Any other: what changed can't be told.
 */

/** The file in the app's home that holds the repositories a person confirmed, by project. */
export const CONFIRMED_REPOSITORIES_FILE = "harden-prod-preview-repositories.json";

const Confirmed = z.object({ projects: z.record(z.string(), z.string()) });

/** The repositories a person confirmed for Prod preview, one per project. */
export class ConfirmedRepositories {
  readonly file: string;

  constructor(home: string) {
    this.file = join(home, CONFIRMED_REPOSITORIES_FILE);
  }

  private read(): Record<string, string> {
    const parsed = Confirmed.safeParse(readJsonFile(this.file));
    return parsed.success ? parsed.data.projects : {};
  }

  /** The repository (`owner/repo`) a person confirmed for `projectId`, or null. */
  confirmed(projectId: string): string | null {
    return this.read()[projectId] ?? null;
  }

  confirm(projectId: string, repository: string): void {
    writeJsonFile(this.file, { projects: { ...this.read(), [projectId]: repository } }, 0o600);
  }
}

/**
 * The project as it was first recorded with a GitHub repository: the oldest `project.created` or
 * `project.updated` event for it whose project is a GitHub one, from the event log. Null when it
 * never had one.
 */
export function firstGithubRecord(db: Db, projectId: string): Project | null {
  const rows = db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        inArray(events.type, ["project.created", "project.updated"]),
        sql`json_extract(${events.payload}, '$.project.id') = ${projectId}`,
        sql`json_extract(${events.payload}, '$.project.kind') = 'github'`,
      ),
    )
    .orderBy(asc(events.seq))
    .limit(1)
    .all();
  const parsed = Project.safeParse(
    (rows[0]?.payload as { project?: unknown } | undefined)?.project,
  );
  return parsed.success ? parsed.data : null;
}

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

const nameOf = (project: Project | null): string | null =>
  project?.kind === "github" ? `${project.github.owner}/${project.github.repo}` : null;

/**
 * The repository to read the base from: the project's record now when it is the first one, or the
 * one a person confirmed; otherwise none (`repositoryChanged`), and what changed can't be told.
 * `shown`: the record now, for the dialogs; `first`: the first record, for the confirmation.
 */
export function baseRepositoryFor(
  project: Project | undefined,
  first: Project | null,
  confirmed: string | null,
): {
  recorded: RecordedRepository | null;
  shown: string | null;
  first: string | null;
  repositoryChanged: boolean;
} {
  const now = recordedRepository(project?.kind === "github" ? project.github : undefined);
  const before = nameOf(first);
  if (!now) return { recorded: null, shown: null, first: before, repositoryChanged: false };
  const ok = same(before, now.repository) || same(confirmed, now.repository);
  return ok
    ? { recorded: now, shown: now.repository, first: before, repositoryChanged: false }
    : { recorded: null, shown: now.repository, first: before, repositoryChanged: true };
}

/** What the dialog on the screen asks before a new repository is used for a project's base. */
export function confirmRepositoryRequest(
  projectName: string,
  now: string,
  first: string | null,
): ConfirmRequest {
  return {
    title: "Prod preview: a project's repository changed",
    message: `Use ${now} as the repository ${projectName}'s prod previews count changes from? The project was first recorded with ${first ?? "no GitHub repository"}. The record follows the project folder's origin, which a session can change. Choose Allow only if you moved the project to ${now} yourself.`,
    allow: "Allow",
  };
}
