import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Project } from "@codeden/contracts";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { createDirectory } from "../files/fs-browser";
import { type ProjectService, slugify } from "../projects/project-service";
import { initRepository, reasonOf, runGit } from "./setup-git";

/** A new app's folder, as the first step of setting up a factory for it (`setup-guide.ts`). */

export interface NewAppDeps {
  exec: Exec;
  projects: Pick<ProjectService, "create">;
  /** CodeDen's data directory: no app is made in there. */
  home: string;
  /** Where new apps go when the person names no folder (`~/codeden-projects`). */
  projectsDir: string;
}

/** What a new app's folder starts with, so secrets and build output are never committed. */
export const GITIGNORE = `# Secrets
.env
.env.*
!.env.example

# Dependencies and build output
node_modules/
dist/
build/
.venv/
__pycache__/

# Logs and operating system files
*.log
.DS_Store
Thumbs.db
`;

export interface NewAppRequest {
  name: string;
  /** One line about it, for the README. */
  description?: string;
  /** Absolute path of an existing folder to create it in; default `projectsDir`. */
  parentDir?: string;
  /**
   * More files to start with, by their path in the project. For CodeDen's own starters (the
   * tutorial's app): no agent's tool passes any, since agents in these roles write no code.
   */
  files?: Record<string, string>;
}

/**
 * A new app: a folder of its own with a README, a .gitignore and git, added as a project. No
 * commit yet, so the vision can be part of the first one (`commit`).
 */
export async function createApp(deps: NewAppDeps, req: NewAppRequest): Promise<Project> {
  // Before anything is on disk: without git there is no factory.
  const version = await runGit(deps.exec, deps.home, ["--version"]);
  if (version.notFound) {
    throw conflict("Git is not installed, and a factory needs it", "git_missing");
  }
  if (version.code !== 0)
    throw conflict(`Git doesn't work here: ${reasonOf(version)}`, "git_failed");
  const parent = resolve(req.parentDir ?? deps.projectsDir);
  if (!req.parentDir) mkdirSync(parent, { recursive: true });
  const name = slugify(req.name);
  if (existsSync(join(parent, name))) {
    throw conflict(
      `There is already a folder ${join(parent, name)}. Pick another name, or add that folder as a project.`,
      "folder_exists",
    );
  }
  const { path } = createDirectory({ parent, name }, deps.home);
  try {
    const about = req.description?.trim();
    const files = {
      "README.md": `# ${req.name.trim()}\n${about ? `\n${about}\n` : ""}`,
      ".gitignore": GITIGNORE,
      ...req.files,
    };
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      writeFileSync(join(path, file), contents);
    }
    await initRepository(deps.exec, path);
    const source = { type: "local" as const, path };
    return (await deps.projects.create({ source, name: req.name.trim() })).project;
  } catch (error) {
    // Created a moment ago and holding only what this wrote.
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
}
