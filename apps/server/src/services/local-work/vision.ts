import type { Project } from "@codeden/contracts";
import { conflict } from "../errors";
import type { Exec } from "../exec";
import { commitFiles } from "../factory/setup-commit";
import { gitLine, isCommitted } from "../factory/setup-git";
import { defaultBranchOf } from "./changes";

/**
 * Commit a saved vision to the default branch of a project whose work is kept here (§9, Local
 * projects): new worktrees start from that branch, so agents find it there. Only that file is
 * committed, whatever else the person has changed or staged.
 */
export function commitVisionWith(exec: Exec, home: string) {
  return async (project: Project, path: string): Promise<void> => {
    if (await isCommitted(exec, project.path, path)) return;
    const branch = defaultBranchOf(project);
    const current = await gitLine(exec, project.path, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "HEAD",
    ]);
    if (current !== branch) {
      throw conflict(
        `It is saved, but not committed: the project's folder has ${current ?? "no branch"} checked out instead of ${branch}. Agents see it once it is committed to ${branch}.`,
        "other_branch",
      );
    }
    const message = "docs: update the project vision";
    await commitFiles(exec, project.path, { message, home, only: path });
  };
}
