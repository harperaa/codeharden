import type { GithubPr } from "@codeden/contracts";
import type { WorkflowFile } from "../ci-filters";

/**
 * What following GitHub needs (`docs/codeharden-verification-page.md`, "Kept in sync"), as a
 * port so its tests run against recorded answers. `github.ts` implements it over the app's
 * GitHub client; every list is asked with its ETag, so an unchanged one costs no rate limit.
 */

/** A check run on a head, with the workflow run's suite it belongs to. */
export interface TrackCheckRun {
  id: number;
  name: string;
  /** `queued`, `in_progress`, `completed`, `waiting`, `requested`, `pending`. */
  status: string;
  conclusion: string | null;
  /** The app's slug (`github-actions`). */
  app: string | null;
  suiteId: number | null;
  url: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface TrackStatus {
  context: string;
  /** `success`, `pending`, `failure`, `error`. */
  state: string;
  description: string | null;
  creator: string | null;
  url: string | null;
  at: string;
}

/** A GitHub Actions workflow run. */
export interface TrackWorkflowRun {
  id: number;
  /** The workflow's name. */
  name: string;
  /** The run's own title (`Desktop installers v2026.1230.1149 (sign and publish)`). */
  title: string;
  /** The workflow file's path (`.github/workflows/ci.yml`). */
  path: string;
  event: string;
  headSha: string;
  headBranch: string | null;
  status: string;
  conclusion: string | null;
  attempt: number;
  suiteId: number | null;
  /** Who started it, or this attempt of it. */
  actor: string | null;
  url: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TrackJob {
  name: string;
  status: string;
  conclusion: string | null;
  attempt: number;
  url: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  steps: Array<{
    name: string;
    status: string;
    conclusion: string | null;
    startedAt: string | null;
    finishedAt: string | null;
  }>;
}

export interface TrackHead {
  runs: TrackCheckRun[];
  /** Newest first. */
  statuses: TrackStatus[];
  workflows: TrackWorkflowRun[];
}

export interface TrackTag {
  name: string;
  sha: string;
}

export interface TrackCommit {
  sha: string;
  parent: string | null;
  login: string | null;
  at: string;
}

export interface TrackGithubRelease {
  tag: string;
  draft: boolean;
  publishedAt: string | null;
  url: string;
  files: string[];
}

export interface TrackNpm {
  /** `dist-tags.latest`. */
  latest: string | null;
  /** When each version was published, by version. */
  versions: Record<string, string>;
}

export interface TrackPort {
  /** How many times this port has asked GitHub or npm since the app started. */
  asked(): number;
  /** Pull requests as last synced (no API call): the open ones, or the closed and merged ones. */
  prs(projectId: string, state: "open" | "closed"): GithubPr[];
  pr(projectId: string, number: number): GithubPr | null;
  /** Whether CI passed on its head, as the Dashboard's merge rule answers it; null: not known. */
  ciPassed(pr: GithubPr): boolean | null;
  /** The pull request's labels now. */
  labels(projectId: string, number: number): Promise<string[]>;
  /** Every path it changes (renamed files' old paths too); `complete` false when cut short. */
  paths(projectId: string, number: number): Promise<{ paths: string[]; complete: boolean }>;
  head(projectId: string, sha: string): Promise<TrackHead>;
  /**
   * The workflow files at a commit or a branch (none when it has no such folder); throws when
   * GitHub didn't answer. One that is there and can't be read, however often it is asked for, has
   * no text.
   */
  workflowFiles(projectId: string, ref: string): Promise<WorkflowFile[]>;
  /** Forget the workflow files and path lists kept for the project's other commits and branches. */
  keepOnly(projectId: string, refs: ReadonlySet<string>): void;
  /** The newest tags, the runs of one workflow file (empty when there is no such file), releases. */
  tags(projectId: string): Promise<TrackTag[]>;
  runsOf(projectId: string, workflowFile: string): Promise<TrackWorkflowRun[]>;
  releases(projectId: string): Promise<TrackGithubRelease[]>;
  /** The jobs of a run's latest attempt. */
  jobs(projectId: string, run: TrackWorkflowRun): Promise<TrackJob[]>;
  commit(projectId: string, sha: string): Promise<TrackCommit>;
  /** The package's metadata from the public registry. */
  npm(packageName: string): Promise<TrackNpm>;
  /**
   * What this project's releases publish: the app's own repository and its npm package; null for
   * any other project, whose releases aren't followed.
   */
  releaseOf(projectId: string): { packageName: string } | null;
}
