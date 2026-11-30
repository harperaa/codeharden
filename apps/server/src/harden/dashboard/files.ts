import type { GithubPrFile } from "@codeden/contracts";
import { changedPaths } from "../../services/factory/policy";
import { FILE_PATHS_MAX, type StoredFiles } from "./store";

/** A head's changed files, compact: totals and every path it touches (renames' old paths too). */
export function changedPathsOf(files: readonly GithubPrFile[]): Omit<StoredFiles, "at"> {
  const paths = changedPaths({
    files: files.map((f) => f.path),
    renamedFrom: files.flatMap((f) => (f.previousPath ? [f.previousPath] : [])),
  });
  return {
    additions: files.reduce((sum, f) => sum + f.additions, 0),
    deletions: files.reduce((sum, f) => sum + f.deletions, 0),
    changedFiles: files.length,
    paths: paths.slice(0, FILE_PATHS_MAX),
    truncated: paths.length > FILE_PATHS_MAX,
  };
}

/** The cache key of a head's files. */
export const filesKey = (projectId: string, number: number, head: string) =>
  `${projectId}:${number}:${head}`;
