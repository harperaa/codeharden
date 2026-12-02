import { join } from "node:path";
import { HARDEN_PREVIEW_HOME_ENV, HARDEN_PREVIEW_ID_ENV } from "@codeden/contracts";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../../json-file";

/**
 * Inside a prod preview: which projects may work from GitHub by themselves
 * (`docs/codeharden-prod-preview.md`, "Duplicate background work"). The installed app works on
 * the same repositories, so in a preview every project starts held: its GitHub isn't polled, and
 * no notice wakes or starts its project manager. A person turns a project's automatic work on in
 * the preview's Settings › Dev previews; the list is in the preview's own home. Any other server
 * holds nothing.
 */

/** The file in the preview's home that lists the projects a person turned automatic work on for. */
export const PREVIEW_PROJECTS_FILE = "harden-preview-projects.json";

const Released = z.object({ released: z.array(z.string()) });

/** This server is a prod preview: the preview's home, else null. */
export function previewHome(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!env[HARDEN_PREVIEW_ID_ENV]) return null;
  const home = env[HARDEN_PREVIEW_HOME_ENV];
  return home ? home : null;
}

/** The projects whose automatic work is on in this preview (none when the file can't be read). */
export function releasedProjects(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = previewHome(env);
  if (!home) return [];
  const parsed = Released.safeParse(readJsonFile(join(home, PREVIEW_PROJECTS_FILE)));
  return parsed.success ? parsed.data.released : [];
}

/**
 * Whether a project's automatic work from GitHub is held: true in a preview (a preview id without
 * a home holds too) until a person turned it on there; false in any other server.
 */
export function hardenPreviewHolds(
  projectId: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!projectId || !env[HARDEN_PREVIEW_ID_ENV]) return false;
  return !releasedProjects(env).includes(projectId);
}

/** Turn a project's automatic work on or off in this preview. */
export function setProjectAutomatic(
  projectId: string,
  automatic: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const home = previewHome(env);
  if (!home) throw new Error("This app isn't a prod preview.");
  const others = releasedProjects(env).filter((id) => id !== projectId);
  writeJsonFile(
    join(home, PREVIEW_PROJECTS_FILE),
    { released: automatic ? [...others, projectId] : others },
    0o600,
  );
}
