import { z } from "zod";
import { GitHubIssueRef, Id, Timestamp } from "./common";

/**
 * Work kept on this computer (§9, Local projects): the work items and changes of a project without
 * a GitHub repository. They are the same entities as GitHub's issues and pull requests
 * (`GithubIssue`, `GithubPr`), carried by the same `issue.*` and `pr.*` events and shown by the same
 * screens, so the factory, the project manager and the inbox work on both alike. What GitHub keeps
 * for its own (descriptions, comments, CI runs) is kept here.
 */

/** Who writes on local work: the person, or CodeDen for them, as with their GitHub account. */
export const LOCAL_WORK_AUTHOR = "you";

const LOCAL_WORK_URL = /^codeden:\/\/work\/([^/]+)\/(\d+)$/;

/**
 * The address of a local work item or change. It leads to a page in CodeDen, never to a website:
 * the UI opens it in place (`parseLocalWorkUrl`). Items and changes share one numbering.
 */
export function localWorkUrl(projectId: string, number: number): string {
  return `codeden://work/${encodeURIComponent(projectId)}/${number}`;
}

/** What a local work address points at; null for any other address. */
export function parseLocalWorkUrl(url: string): { projectId: string; number: number } | null {
  const match = LOCAL_WORK_URL.exec(url);
  if (!match?.[1] || !match[2]) return null;
  return { projectId: decodeURIComponent(match[1]), number: Number(match[2]) };
}

export const isLocalWorkUrl = (url: string): boolean => LOCAL_WORK_URL.test(url);

/** What a local change has besides its `GithubPr` row. */
export const LocalChange = z.object({
  projectId: Id,
  number: z.int().positive(),
  /** Its description (Markdown). */
  body: z.string(),
  /** The commit on the default branch it merged as; null until then. */
  mergeSha: z.string().nullable(),
  /** The commit that undid the merge; null unless a person undid it. */
  undoneSha: z.string().nullable(),
  /**
   * CodeHarden: what the change's checks ran on at this head, as git's tree ids: the last finished
   * run and the newest one asked for. A failed one keeps counting when nothing would run any more.
   */
  hardenChecked: z.object({ headSha: z.string(), trees: z.array(z.string()) }).optional(),
  updatedAt: Timestamp,
});
export type LocalChange = z.infer<typeof LocalChange>;

/** A comment on a local work item or change. */
export const LocalComment = z.object({
  id: z.int().positive(),
  projectId: Id,
  /** The item or change it is on. */
  number: z.int().positive(),
  author: z.string(),
  body: z.string(),
  createdAt: Timestamp,
});
export type LocalComment = z.infer<typeof LocalComment>;

/** The end of a local check's output that is kept with its result (characters). */
export const LOCAL_CHECK_OUTPUT_KEPT = 8_000;

/** How one of the project's checks ended. */
export const LocalCheckResult = z.object({
  command: z.string(),
  passed: z.boolean(),
  timedOut: z.boolean(),
  exitCode: z.int().nullable(),
  durationMs: z.int().nonnegative(),
  /** The end of its output, at most `LOCAL_CHECK_OUTPUT_KEPT` characters. */
  output: z.string(),
});
export type LocalCheckResult = z.infer<typeof LocalCheckResult>;

/**
 * One finished run of the project's checks. A result belongs to the exact files it ran on (`tree`,
 * git's id of them), so a change that was checked on top of the default branch needs no second run
 * once it is merged there.
 */
export const LocalCheckRun = z.object({
  projectId: Id,
  tree: z.string().min(1),
  /** The commands of the run, setup first; another list needs another run. */
  commands: z.array(z.string()),
  state: z.enum(["success", "failure"]),
  results: z.array(LocalCheckResult),
  startedAt: Timestamp,
  finishedAt: Timestamp,
});
export type LocalCheckRun = z.infer<typeof LocalCheckRun>;

/** Persisted events of local work. Each carries the whole record, an upsert. */
export const LOCAL_WORK_EVENT_PAYLOADS = {
  "local.change.saved": z.object({ change: LocalChange }),
  "local.comment.added": z.object({ comment: LocalComment }),
  "local.checks.finished": z.object({ run: LocalCheckRun }),
} as const;

/** `POST /api/prs/:id/undo`: undo a merged local change with a new commit on the default branch. */
export const UndoLocalChangeResponse = z.object({ sha: z.string() });
export type UndoLocalChangeResponse = z.infer<typeof UndoLocalChangeResponse>;

/** `POST /api/projects/:id/github/issues/:number/state`: close or reopen a work item. */
export const SetIssueStateRequest = z.object({
  state: z.enum(["open", "closed"]),
  /** Why it is closed; `completed` when left out. */
  reason: z.enum(["completed", "not_planned"]).optional(),
});
export type SetIssueStateRequest = z.infer<typeof SetIssueStateRequest>;

/** Where a project's move from local work to its GitHub repository stands. */
export const GithubMove = z.object({
  /** `owner/name` it moves to. */
  repository: z.string(),
  /** Work in progress that finishes here first. */
  inProgress: z.int().nonnegative(),
  /** Open work items that are copied to GitHub as issues. */
  openItems: z.int().nonnegative(),
  /** What the person has to do before it can go on; null when nothing. */
  blockedBy: z.string().nullable(),
});
export type GithubMove = z.infer<typeof GithubMove>;

/** A local work item and the GitHub issue it became. */
export const MovedIssue = z.object({ from: z.int().positive(), to: GitHubIssueRef });
export type MovedIssue = z.infer<typeof MovedIssue>;
