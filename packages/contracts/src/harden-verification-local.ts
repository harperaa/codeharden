import { z } from "zod";
import { Id } from "./common";

/**
 * Verification's local test jobs (phase 4b, `docs/codeharden-verification-design.md` §3.2, "Local
 * tests"): a project's confirmed `test` or `testRelated` command, run on exactly one pull request
 * head in a detached checkout of that commit. A project on this computer runs it here; a sandboxed
 * project runs it inside the review session's sandbox through that session's own runner, with the
 * runner commands below.
 *
 * Only the server starts a job, and only with the commands a person stored and confirmed in
 * `<home>/harden-verification.json`: no runner, agent, tool or repository file names a command.
 * The runner is untrusted: the server acts only on answers about the job it started (`jobId`, a
 * random id), from the runner the review session is routed to. The command runs with no shell:
 * it is split into words, and the file list is passed as separate arguments.
 */

/** Most changed or failing test files one job is given; more and the job runs the whole `test`. */
export const VERIFICATION_LOCAL_FILES_MAX = 500;

/** Longest stored local test command. */
export const VERIFICATION_LOCAL_COMMAND_MAX = 500;

/** The placeholder in `testRelated` that the file list replaces, as separate arguments. */
export const VERIFICATION_LOCAL_FILES_PLACEHOLDER = "{files}";

/** A test command's characters that only a shell reads: refused, as nothing runs one. */
export const VERIFICATION_LOCAL_SHELL_CHARS = /[;&|<>`$\\\n\r]/;

/** The page's suggestion for a Vitest repository, offered only through the confirmation. */
export const VERIFICATION_LOCAL_VITEST_SUGGESTION = {
  test: "pnpm exec vitest run",
  testRelated: "pnpm exec vitest related --run {files}",
} as const;

/** Which of the two commands a job runs: the whole suite, or the tests related to some files. */
export const VerificationLocalTestKind = z.enum(["test", "testRelated"]);
export type VerificationLocalTestKind = z.infer<typeof VerificationLocalTestKind>;

/** The server's id for one job; the runner echoes it and knows no other. */
export const HardenVerifyJobId = z.string().regex(/^[a-z0-9]{16,64}$/);
export type HardenVerifyJobId = z.infer<typeof HardenVerifyJobId>;

/** A full commit id (sha-1), as GitHub names a pull request's head. */
const CommitSha = z.string().regex(/^[0-9a-f]{40}$/);

/** A repository-relative path of a test file or a changed file: no absolute path, no `..`. */
export const VerificationLocalPath = z
  .string()
  .min(1)
  .max(1000)
  .refine((p) => !p.startsWith("/") && !p.startsWith("-") && !p.split(/[\\/]/).includes(".."), {
    message: "A repository-relative path",
  });

/** A stored local test command: plain words, no shell syntax. */
const LocalCommand = z
  .string()
  .trim()
  .min(1)
  .max(VERIFICATION_LOCAL_COMMAND_MAX)
  .refine((c) => !VERIFICATION_LOCAL_SHELL_CHARS.test(c), {
    message: "The command runs without a shell: no ; & | < > ` $ \\ or line breaks",
  });

/**
 * The two commands as a person confirms them (`VerificationSettingsPatch.localTests`). `test` is
 * the whole suite; `testRelated` runs the tests related to the files in its `{files}` placeholder.
 * Both null switch local tests off.
 */
export const VerificationLocalTestsInput = z
  .strictObject({
    test: LocalCommand.nullable(),
    testRelated: LocalCommand.nullable(),
  })
  .refine(
    (t) =>
      t.testRelated === null ||
      t.testRelated.split(/\s+/).includes(VERIFICATION_LOCAL_FILES_PLACEHOLDER),
    {
      message: "The related-tests command names the files with a separate {files} word",
      path: ["testRelated"],
    },
  )
  .refine((t) => t.testRelated === null || t.test !== null, {
    message: "The related-tests command needs the whole-suite command too",
    path: ["test"],
  });
export type VerificationLocalTestsInput = z.infer<typeof VerificationLocalTestsInput>;

/**
 * `harden.verify.start`: run the job in a detached checkout of `headSha`, made from the session's
 * clone (`cwd`, inside the runner's own workspace) and removed after it. `files` are the
 * `testRelated` placeholder's files, or for `test` the failing files a retry runs alone (empty:
 * the whole suite). A start for a session whose job runs replaces it.
 */
export const HardenVerifyStartCommand = z.object({
  name: z.literal("harden.verify.start"),
  sessionId: Id,
  jobId: HardenVerifyJobId,
  /** The session's workspace in the sandbox, as its runner reported it when it was made. */
  cwd: z.string().min(1).max(4096),
  kind: VerificationLocalTestKind,
  /** The confirmed command of that kind, from the server's settings only. */
  command: LocalCommand,
  files: z.array(VerificationLocalPath).max(VERIFICATION_LOCAL_FILES_MAX).default([]),
  headSha: CommitSha,
  timeoutMs: z
    .int()
    .min(1_000)
    .max(2 * 60 * 60_000),
});
export type HardenVerifyStartCommand = z.infer<typeof HardenVerifyStartCommand>;

export const HardenVerifyStarted = z.object({ jobId: HardenVerifyJobId });
export type HardenVerifyStarted = z.infer<typeof HardenVerifyStarted>;

/** `harden.verify.status`: where the job stands. */
export const HardenVerifyStatusCommand = z.object({
  name: z.literal("harden.verify.status"),
  sessionId: Id,
  jobId: HardenVerifyJobId,
});
export type HardenVerifyStatusCommand = z.infer<typeof HardenVerifyStatusCommand>;

/**
 * A job's state: `running`; `passed` (the command exited 0); `failed` (it exited otherwise, or
 * timed out); `skipped` (the checkout of the head couldn't be made, so nothing ran).
 */
export const VerificationLocalJobState = z.enum(["running", "passed", "failed", "skipped"]);
export type VerificationLocalJobState = z.infer<typeof VerificationLocalJobState>;

/** What a finished job found; the same whether it ran here or in a sandbox. */
export const VerificationLocalJobResult = z.object({
  state: VerificationLocalJobState.exclude(["running"]),
  /**
   * The failing test files Vitest's JSON report named, repository-relative; null when no report
   * named them (another runner, or a failure before any test ran): a retry then runs everything.
   */
  failedFiles: z.array(VerificationLocalPath).max(VERIFICATION_LOCAL_FILES_MAX).nullable(),
  /** Why it failed or was skipped, or the output's last lines; plain text. */
  detail: z.string().max(2000),
});
export type VerificationLocalJobResult = z.infer<typeof VerificationLocalJobResult>;

export const HardenVerifyJobState = z.object({
  jobId: HardenVerifyJobId,
  /** False when the runner has no such job (it restarted, or the sandbox was stopped). */
  known: z.boolean(),
  /** Null while it runs or when unknown. */
  result: VerificationLocalJobResult.nullable(),
});
export type HardenVerifyJobState = z.infer<typeof HardenVerifyJobState>;

/** `harden.verify.stop`: end the job's processes (the process-family rule), and forget it. */
export const HardenVerifyStopCommand = z.object({
  name: z.literal("harden.verify.stop"),
  sessionId: Id,
  jobId: HardenVerifyJobId,
});
export type HardenVerifyStopCommand = z.infer<typeof HardenVerifyStopCommand>;

export const HardenVerifyStopped = z.object({
  /** False when the runner had no such job. */
  stopped: z.boolean(),
});
export type HardenVerifyStopped = z.infer<typeof HardenVerifyStopped>;

/** The job's commands, spread into the fork's runner commands (`harden-sandboxes-stats.ts`). */
export const HardenVerifyRunnerCommands = [
  HardenVerifyStartCommand,
  HardenVerifyStatusCommand,
  HardenVerifyStopCommand,
] as const;

/** Their results. */
export const HardenVerifyRunnerCommandResults = {
  "harden.verify.start": HardenVerifyStarted,
  "harden.verify.status": HardenVerifyJobState,
  "harden.verify.stop": HardenVerifyStopped,
} as const;
