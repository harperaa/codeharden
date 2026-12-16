import type { GithubPrFile } from "@codeden/contracts";
import { changedPaths } from "../../services/factory/policy";
import { protectedPaths, sensitiveAreas } from "./sensitive";
import { FILE_PATHS_MAX, type StoredFiles } from "./store";

/**
 * A head's changed files, compact: totals and every path it touches (renames' old paths too).
 * A list longer than `FILE_PATHS_MAX` keeps the paths in a sensitive or always-protected area
 * first and is marked `truncated`, which the scores treat as "a protected path can't be ruled
 * out" (`scoring.ts`, cap `files_truncated`).
 */
export function changedPathsOf(files: readonly GithubPrFile[]): Omit<StoredFiles, "at"> {
  const all = changedPaths({
    files: files.map((f) => f.path),
    renamedFrom: files.flatMap((f) => (f.previousPath ? [f.previousPath] : [])),
  });
  const telling = (p: string) =>
    sensitiveAreas([p]).length > 0 || protectedPaths([p], []).length > 0;
  const paths =
    all.length > FILE_PATHS_MAX ? [...all.filter(telling), ...all.filter((p) => !telling(p))] : all;
  return {
    additions: files.reduce((sum, f) => sum + f.additions, 0),
    deletions: files.reduce((sum, f) => sum + f.deletions, 0),
    changedFiles: files.length,
    paths: paths.slice(0, FILE_PATHS_MAX),
    truncated: all.length > FILE_PATHS_MAX,
  };
}

/** The cache key of a head's files. */
export const filesKey = (projectId: string, number: number, head: string) =>
  `${projectId}:${number}:${head}`;
