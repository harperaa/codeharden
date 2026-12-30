import { z } from "zod";
import { Id, Timestamp } from "./common";
import { AutonomyMode, FactoryLimits } from "./factory";

/**
 * Setting a project up as a software or dark factory (§10.1): what is in place, what is missing
 * next, and the GitHub repository CodeDen creates for a project once a person agreed to its name
 * and visibility. The orchestrator and the project managers walk a person through it with their
 * setup tools, which call the same service the UI does (`services/factory/setup-guide.ts`).
 */

/** The steps, in the order they are done. */
export const FACTORY_SETUP_STEPS = [
  /** Write the project vision. */
  "vision",
  /** Tell git who the person is (`user.name`, `user.email`), before a commit can be made. */
  "git_identity",
  /** Make the first commit, or commit the vision to a repository that has commits already. */
  "commit",
  /** Sign in to GitHub, only for a project whose repository is there already. */
  "github_login",
  /** Push to the project's GitHub repository, only when it has one that is still empty. */
  "repository",
  /** Switch the software or dark factory on. */
  "mode",
] as const;
export const FactorySetupStep = z.enum(FACTORY_SETUP_STEPS);
export type FactorySetupStep = z.infer<typeof FactorySetupStep>;

/** Everything about a project that matters for setting its factory up, read fresh. */
export const FactorySetupState = z.object({
  projectId: Id,
  name: z.string(),
  path: z.string(),
  git: z.object({
    isRepo: z.boolean(),
    /** The branch checked out; null outside a repository or on a detached HEAD. */
    branch: z.string().nullable(),
    commits: z.int().nonnegative(),
    /** Files changed or new since the last commit, ignored ones left out. */
    uncommittedFiles: z.int().nonnegative(),
    /** Who commits are made as; null while git doesn't know a name and an email address. */
    identity: z.object({ name: z.string(), email: z.string() }).nullable(),
  }),
  github: z.object({
    connected: z.boolean(),
    login: z.string().nullable(),
    /** `owner/name` of the project's repository; null for a local-only project. */
    repository: z.string().nullable(),
    /** Why GitHub isn't connected. */
    message: z.string().nullable(),
    /** What the person runs in a terminal to sign in; null while connected. */
    signInCommand: z.string().nullable(),
  }),
  vision: z.object({
    exists: z.boolean(),
    path: z.string(),
    /** Whether the file as it is now is in the project's last commit. */
    committed: z.boolean(),
  }),
  /**
   * Where the factory's work is kept: GitHub's issues and pull requests, or CodeDen itself for a
   * project without a GitHub repository. GitHub is recommended, never required.
   */
  tracker: z.enum(["github", "local"]),
  /** The commands that check a change (`.codeden/project.json` `checks`). */
  checks: z.array(z.string()),
  mode: AutonomyMode,
  dailyBudget: FactoryLimits.shape.dailyBudget,
  autoMerge: z.boolean(),
  /** The project's or the global kill switch is on: a factory wouldn't run. */
  stopped: z.boolean(),
  /**
   * How the app is started to look at it (`.codeden/project.json` `devServer`, or a `dev` or
   * `start` script); null when CodeDen can't tell. Useful, never required.
   */
  devServer: z.object({ command: z.string(), port: z.int().nullable() }).nullable(),
  /** The steps still to do, in order; empty while a factory mode is on and everything is there. */
  missing: z.array(FactorySetupStep),
  /** The first of `missing`. */
  next: FactorySetupStep.nullable(),
});
export type FactorySetupState = z.infer<typeof FactorySetupState>;

export const RepositoryVisibility = z.enum(["private", "public"]);
export type RepositoryVisibility = z.infer<typeof RepositoryVisibility>;

/** A repository name GitHub takes as it is, so the name agreed to is the name created. */
export const RepositoryName = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9_.-]+$/, "Use letters, digits, hyphens, underscores and dots")
  .refine((name) => name !== "." && name !== ".." && !/\.git$/i.test(name), "Not a usable name");

/** The account or organization a repository belongs to. */
export const RepositoryOwner = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, "Not a GitHub account or organization");

/**
 * The exact thing a person agrees to before CodeDen creates a repository: the name, who can see
 * it, and the commit that is pushed. An answer covers this proposal and no other.
 */
export const RepositoryProposal = z.object({
  projectId: Id,
  owner: RepositoryOwner,
  name: RepositoryName,
  visibility: RepositoryVisibility,
  branch: z.string().min(1),
  /** The commit pushed, with everything it builds on. */
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  commits: z.int().positive(),
  files: z.int().nonnegative(),
});
export type RepositoryProposal = z.infer<typeof RepositoryProposal>;

/**
 * The GitHub repository CodeDen is making for a project: written before GitHub is asked for it, so
 * a try that is cut off is finished on the same one. CodeDen's own record, never the project's:
 * what a project's folder says could be written by anyone who works there.
 */
export const StartedRepository = z.object({
  projectId: Id,
  owner: RepositoryOwner,
  name: RepositoryName,
  visibility: RepositoryVisibility,
  /** GitHub's own id of it, which no other repository of that name has; null until it answered. */
  githubId: z.int().positive().nullable(),
  startedAt: Timestamp,
  /** When there was nothing left to finish: the project is connected, or GitHub said no. */
  settledAt: Timestamp.nullable(),
});
export type StartedRepository = z.infer<typeof StartedRepository>;

/** What came of asking to create a repository. Only `created` changed anything. */
export const CreateRepositoryResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("created"),
    /** False when the repository was there already, and only the project's commits were pushed. */
    isNew: z.boolean(),
    repository: z.string(),
    url: z.url(),
    visibility: RepositoryVisibility,
    branch: z.string(),
    commits: z.int().positive(),
  }),
  /** The person said something other than yes: what they typed or picked. */
  z.object({ status: z.literal("declined"), answer: z.string().nullable() }),
  /** The question waits in the inbox; ask for the same repository again once it is answered. */
  z.object({ status: z.literal("pending") }),
]);
export type CreateRepositoryResult = z.infer<typeof CreateRepositoryResult>;

/**
 * What came of an agent's request to switch the mode, auto-merge or the daily budget. Anything
 * that lets the factory do more by itself waits for the person's own yes, as a repository does.
 */
export const SwitchModeResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("switched"), mode: AutonomyMode, limits: FactoryLimits }),
  z.object({ status: z.literal("declined"), answer: z.string().nullable() }),
  z.object({ status: z.literal("pending") }),
]);
export type SwitchModeResult = z.infer<typeof SwitchModeResult>;
