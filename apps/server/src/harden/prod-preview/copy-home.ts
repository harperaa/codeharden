import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { HardenSandboxesSettings, Settings } from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";
import type { Exec } from "../../services/exec";
import { copyDatabase, diskRefusal, listProjects } from "./copy-db";
import { UPLOAD_PACK } from "./isolated-git";

/**
 * Fill a "Copy of my setup" home from the installed one (`docs/codeharden-prod-preview.md`). The
 * installed home is only read: its database through a read-only snapshot, its files by reading.
 * Each project that is a git repository is cloned into the preview's folder, and the copy points
 * at the clone, so nothing the preview does (worktrees, branches, commits) reaches your checkout.
 */

/** The installed home's files a copy reads, and why each other file is left out (the plan). */
export const COPIED_FILES = ["settings.json", "harden-sandboxes.json", "harden-dashboard.json"];
/** Copied only with the credentials tick: it says which sign-ins exist (no secret). */
export const CREDENTIAL_FILES = ["harden-sandbox-sign-in.json"];
/** Folders copied whole: the Agents page's own state (hooks switched off). */
export const COPIED_DIRS = ["agent-config"];

export interface CopyHomeInput {
  /** The installed home (read only). */
  from: string;
  /** The preview's data folder (empty, made by `freshHome`). */
  to: string;
  /** Where the project clones go (inside the preview's folder, beside its home). */
  projectsDir: string;
  credentials: boolean;
  exec: Exec;
  now: () => Date;
  progress: (line: string) => void;
  /**
   * The preview was stopped: no further project is cloned (a clone under way runs to its end or
   * its time limit; `Exec` can't end it early), and the copy ends with an error.
   */
  stopped?: () => boolean;
}

export interface CopyHomeResult {
  projects: number;
  cloned: number;
  /** Projects archived in the copy, with why. */
  notCopied: string[];
  /**
   * What the copy holds, read back from its own files: the settings and the Sandboxes settings
   * the preview must report once it runs (`verify.ts`). Undefined when a file wasn't copied.
   */
  copied: { settings: unknown; sandboxes: unknown };
}

/** Why this build can't use the installed home's files for a copy; null when it can. */
export function copyRefusal(from: string): string | null {
  // A file that is there must parse and fit this build's schema; a missing one copies as nothing.
  const unreadable = (
    name: string,
    schema: { safeParse: (v: unknown) => { success: boolean } },
  ) => {
    const file = join(from, name);
    if (!existsSync(file)) return false;
    const value = readJsonFile(file);
    return value === undefined || !schema.safeParse(value).success;
  };
  if (unreadable("settings.json", Settings)) {
    return "Your settings.json can't be read, so it can't be copied.";
  }
  if (unreadable("harden-sandboxes.json", HardenSandboxesSettings)) {
    return "Your Sandboxes settings (harden-sandboxes.json) can't be read, so they can't be copied.";
  }
  if (!existsSync(join(from, "codeden.db"))) return "Your home has no database to copy.";
  return null;
}

/** A project's clone folder: `<projectsDir>/<slug>`, the slug kept to safe characters. */
function cloneDir(projectsDir: string, slug: string, id: string): string {
  const safe = slug.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "") || id;
  return join(projectsDir, safe);
}

/**
 * Clone `path` into `dest`, with the origin pointing where the project's origin points. `exec`
 * is the isolated git's (`IsolatedGit.exec`): none of your git settings are used, and objects
 * are fetched (never linked to the project's object store) through `UPLOAD_PACK`, whose
 * `upload-pack` does read the project's repository settings. The project's `origin` is read as
 * written (no `insteadOf`, no includes) and copied, so the project's own `origin` setting, which
 * an agent in a session can change, decides where the clone pushes. (Only a copy home clones
 * projects, and a copy isn't available in this version: `HARDEN_PROD_PREVIEW_COPY_AVAILABLE`.)
 */
export async function cloneProject(exec: Exec, path: string, dest: string): Promise<string | null> {
  const noHooks = ["-c", "core.hooksPath=/dev/null"];
  const uploadPack = `--upload-pack=${UPLOAD_PACK}`;
  const cloned = await exec(
    "git",
    [...noHooks, "clone", "--quiet", "--no-local", uploadPack, "--", path, dest],
    { timeoutMs: 10 * 60_000 },
  );
  if (cloned.code !== 0) {
    return (cloned.stderr || cloned.stdout).trim().slice(0, 300) || "git clone failed";
  }
  // Every local branch of your checkout, the project's default branch among them, as a branch of
  // the clone (a clone alone has only the one that was checked out).
  const branches = await exec(
    "git",
    [
      ...noHooks,
      "-C",
      dest,
      "fetch",
      "--quiet",
      "--update-head-ok",
      uploadPack,
      "origin",
      "+refs/heads/*:refs/heads/*",
    ],
    { timeoutMs: 5 * 60_000 },
  );
  if (branches.code !== 0) return "the checkout's branches couldn't be copied into the clone";
  const origin = await exec(
    "git",
    ["-C", path, "config", "--no-includes", "--get", "remote.origin.url"],
    { timeoutMs: 15_000 },
  );
  const url = origin.code === 0 ? origin.stdout.trim() : "";
  // The clone's origin is your checkout; it becomes the project's own remote (or none).
  const set = url
    ? await exec("git", ["-C", dest, "remote", "set-url", "origin", url], { timeoutMs: 15_000 })
    : await exec("git", ["-C", dest, "remote", "remove", "origin"], { timeoutMs: 15_000 });
  return set.code === 0 ? null : "the clone's remote couldn't be set";
}

export async function copyHome(input: CopyHomeInput): Promise<CopyHomeResult> {
  const { from, to, now } = input;
  const at = now().toISOString();
  const projects = listProjects(join(from, "codeden.db"));
  mkdirSync(input.projectsDir, { recursive: true });
  const placed = new Map<string, { path: string; archive: boolean }>();
  const notCopied: string[] = [];
  let cloned = 0;
  for (const project of projects) {
    if (input.stopped?.()) throw new Error("the preview was stopped while its home was copied");
    const dest = cloneDir(input.projectsDir, project.slug, project.id);
    // A folder that doesn't exist: an archived or uncloned project can't reach your folder.
    const absent = { path: join(input.projectsDir, `${project.id}-not-copied`), archive: true };
    if (project.archived) {
      placed.set(project.id, absent);
      continue;
    }
    if (!project.isGitRepo || !existsSync(project.path)) {
      placed.set(project.id, absent);
      notCopied.push(
        `${project.slug}: ${project.isGitRepo ? "its folder is gone" : "not a git repository, so it can't be cloned"}; archived in the preview`,
      );
      continue;
    }
    input.progress(`Cloning ${project.slug}`);
    const problem = await cloneProject(input.exec, project.path, dest);
    if (problem) {
      placed.set(project.id, absent);
      notCopied.push(`${project.slug}: ${problem}; archived in the preview`);
      continue;
    }
    cloned++;
    placed.set(project.id, { path: dest, archive: false });
  }
  if (input.stopped?.()) throw new Error("the preview was stopped while its home was copied");
  const space = diskRefusal(join(from, "codeden.db"), to);
  if (space) throw new Error(space);
  input.progress("Copying the database (a snapshot; yours is only read)");
  await copyDatabase({
    source: join(from, "codeden.db"),
    target: join(to, "codeden.db"),
    now: at,
    placements: Object.fromEntries(placed),
    missingPrefix: join(input.projectsDir, sep),
  });
  for (const name of [...COPIED_FILES, ...(input.credentials ? CREDENTIAL_FILES : [])]) {
    copyJson(join(from, name), join(to, name));
  }
  // The runner images the installed app prepared stay its own: the copy never knows them.
  // Taken out of the file as it is, whether or not this build can read the rest of it.
  const sandboxes = readJsonFile(join(to, "harden-sandboxes.json"));
  if (sandboxes !== null && typeof sandboxes === "object" && !Array.isArray(sandboxes)) {
    writeJsonFile(join(to, "harden-sandboxes.json"), { ...sandboxes, snapshots: {} }, 0o600);
  }
  for (const dir of COPIED_DIRS) {
    if (existsSync(join(from, dir))) {
      cpSync(join(from, dir), join(to, dir), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      });
    }
  }
  return {
    projects: projects.length,
    cloned,
    notCopied,
    copied: {
      settings: readJsonFile(join(to, "settings.json")),
      sandboxes: readJsonFile(join(to, "harden-sandboxes.json")),
    },
  };
}

/** Copy a JSON file as text, owner-only; a missing file is skipped. */
function copyJson(source: string, target: string): void {
  if (!existsSync(source)) return;
  try {
    writeJsonFile(target, JSON.parse(readFileSync(source, "utf8")), 0o600);
  } catch {
    // Unreadable: the preview starts without it, as a home that never had it.
  }
}
