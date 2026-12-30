import type {
  DiffFileStat,
  MergeCheck,
  Project,
  Session,
  VerificationCause,
} from "@codeden/contracts";
import { evaluateChecks, hasTestResults } from "../../services/factory/checks";
import type { FactoryPr } from "../../services/factory/github-port";
import { changeEntries, changeKey } from "./change-key";
import { causeOf } from "./outcome";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";
import { Recorder } from "./recorder";
import { sessionQualifies } from "./rules";
import { sizeAllowance } from "./size-allowance";

/**
 * Preflight (`docs/codeharden-verification-design.md` §3.1, "Preflight"): stage 0 on a session's
 * branch before its pull request exists, asked by `create_pull_request` (call site 7). Code only,
 * nothing of the change is run. Its first answer for a change with failures opens nothing; a
 * second call with the same `changeKey` and the same failures opens it, and its own errors never
 * refuse, so it can never keep a session from opening its pull request.
 */

/** What `create_pull_request` sends that preflight reads. */
export interface PreflightRequest {
  /** The pull request's title: stage 0's protected-topic reading sees it as the run would. */
  title?: string;
  body?: string;
  draft?: boolean;
  base?: string;
  commitMessage?: string;
}

/** `answer`: return it and open nothing; `line`: open as usual and add it (when not null). */
export type PreflightResult = { answer: string } | { line: string | null };

/** Stage 0's checks a preflight can decide before a pull request exists. */
const PREFLIGHT_CHECKS: ReadonlySet<MergeCheck["name"]> = new Set([
  "protected_paths",
  "size",
  "test_results",
]);

const OPEN: PreflightResult = { line: null };

export interface PreflightContext {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  modeActive(projectId: string): boolean;
  /** False once the record this call began on was replaced (a new record started, or starting). */
  live?: () => boolean;
}

/** A failure of a port: whose it was decides the cause recorded. */
class PortError extends Error {
  constructor(
    readonly reason: VerificationCause,
    readonly why: string,
  ) {
    super(why);
  }
}

const viaRunner = <T>(p: Promise<T>) =>
  p.catch((error: unknown) => {
    throw new PortError(
      "provider_unavailable",
      `the session's runner didn't answer (${String(error)})`,
    );
  });
const viaGithub = <T>(p: Promise<T>) =>
  p.catch((error: unknown) => {
    throw new PortError("github_error", `GitHub didn't answer (${String(error)})`);
  });

export async function runPreflight(
  c: PreflightContext,
  sessionId: string,
  input: PreflightRequest,
): Promise<PreflightResult> {
  const { ports } = c;
  const live = c.live ?? (() => true);
  // Started during a record reset: nothing is asked of the runner or GitHub, and it opens.
  if (!live()) return OPEN;
  const session = ports.sessions.get(sessionId);
  const projectId = session?.projectId;
  if (!session || !projectId || !session.branch || input.draft) return OPEN;
  const project = ports.projects().find((p) => p.id === projectId);
  if (!project || !c.modeActive(projectId) || c.db.status().state !== "ok") return OPEN;
  if (!ports.github.isGithubProject(projectId) || !sessionQualifies(session, projectId))
    return OPEN;
  const { defaultBranch } = ports.github.repo(projectId);
  const base = input.base ?? session.baseBranch ?? defaultBranch;
  // A pull request into another branch wouldn't qualify for the mode either.
  if (base !== defaultBranch) return OPEN;
  const startedAt = ports.now().toISOString();
  const recorder = new Recorder(c.db, () => ports.now());
  // A run like every other (`run.started`, its stage 0 `check.finished`, `run.finished`), with
  // `trigger: preflight` and no pull request or head yet.
  const start = (key: string | null) =>
    recorder.startRun({
      projectId,
      origin: "verification",
      prNumber: null,
      headSha: null,
      changeKey: key,
      diffKey: null,
      trigger: "preflight",
      cause: null,
      requestedBy: { kind: "session", sessionId },
      changeClass: null,
      areas: null,
      reviewerUsed: null,
      outside: false,
      prSession: { sessionId, startedBy: session.startedBy?.kind ?? null },
      full: true,
      previousRunId: null,
    });
  try {
    // Only before a pull request exists: a call that updates one is covered by its run.
    if (await viaGithub(ports.github.hasOpenPr(projectId, session.branch))) return OPEN;
    // Uncommitted changes without a commit message: the tool's own refusal, no preflight.
    const uncommitted = await viaRunner(ports.sessions.uncommitted(session));
    if (uncommitted > 0 && !input.commitMessage) return OPEN;
    const baseSha = await viaRunner(ports.sessions.remoteCommit(session, `origin/${base}`));
    if (!baseSha) throw new PortError("github_error", `origin/${base} can't be read`);
    const diff = await viaRunner(ports.sessions.diffToWorkingTree(session, `origin/${base}`));
    // The record changed while the runner answered: nothing of this call is looked up in the new
    // one or written there, and the pull request opens as usual.
    if (!live()) return OPEN;
    const body = input.body ?? "";
    const key = changeKey({
      entries: changeEntries(diff.diff),
      baseSha,
      hasTestResults: hasTestResults(body),
    });
    const allowed = sizeAllowance(c.db, { projectId, prNumber: null, sessionId });
    const checks = stage0(
      ports,
      project,
      session,
      { title: input.title ?? "", body },
      diff.files,
      allowed?.reason ?? null,
    );
    const failures = checks.filter((x) => x.state === "fail");
    const names = failures
      .map((x) => x.name)
      .sort()
      .join(",");
    // Asked before this call is recorded: an earlier call for the same change failed the same way.
    const told =
      failures.length > 0 &&
      c.db
        .preflights({ sessionId })
        .some(
          (p) => p.changeKey === key && p.state === "failed" && failedNames(c.db, p.id) === names,
        );
    const run = start(key);
    for (const x of checks) {
      recorder.check(run, x, {
        cause: causeOf(x, { review: null, failedCi: [], ciCauseNames: {} }),
        actor: { kind: "code" },
        startedAt,
      });
    }
    recorder.finishRun(run, failures.length === 0 ? "passed" : "failed");
    if (failures.length === 0) return { line: "preflight: stage 0 passed" };
    if (told) {
      return {
        line: `preflight: opened with stage 0 failures (${names.replaceAll(",", ", ")}); the run on the pull request checks them again`,
      };
    }
    return { answer: refusal(failures, sessionId) };
  } catch (error) {
    const port = error instanceof PortError ? error : new PortError("github_error", String(error));
    if (!live()) return OPEN;
    try {
      // Its own error: recorded as a run that ended `error` with the cause, no checks.
      recorder.finishRun(start(null), "error", { cause: port.reason });
    } catch (recordError) {
      ports.log(`verification: record a preflight: ${String(recordError)}`);
    }
    ports.log(`verification: preflight for ${sessionId} couldn't run: ${port.why}`);
    return { line: "preflight: not run (it couldn't read the change); opened as usual" };
  }
}

/** A preflight run's failing checks, as one sorted list. */
const failedNames = (db: VerificationRecordDb, runId: string) =>
  db
    .preflightChecks(runId)
    .filter((x) => x.state === "fail")
    .map((x) => x.check)
    .sort()
    .join(",");

/** The factory's own checks on the change as it would be pushed: protected paths, size, test results. */
function stage0(
  ports: VerificationPorts,
  project: Project,
  session: Session,
  pr0: { title: string; body: string },
  files: readonly DiffFileStat[],
  /** Why the PM allowed this session's next pull request over the size limit; null: it didn't. */
  largeChange: string | null,
): MergeCheck[] {
  const { title, body } = pr0;
  const pr: FactoryPr = {
    // No pull request yet: the checks read files, sizes, the title and the body, never the ref.
    ref: { number: 0, url: "", state: "open" },
    title,
    body,
    headSha: null,
    headBranch: session.branch ?? "",
    checks: "none",
    failedChecks: [],
    mergeable: "unknown",
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    files: files.map((f) => f.path),
    renamedFrom: files.flatMap((f) => (f.oldPath ? [f.oldPath] : [])),
    fileLines: files.map((f) => ({
      path: f.path,
      ...(f.oldPath ? { previousPath: f.oldPath } : {}),
      lines: f.additions + f.deletions,
    })),
  };
  const tuning = ports.tuning(project.id);
  return evaluateChecks({
    pr,
    issueTitle: null,
    review: null,
    approvedHead: null,
    reviewer: null,
    type: null,
    evidence: null,
    // Nothing can be attached before the pull request exists: only its description counts.
    testOutput: false,
    audit: null,
    auditConfigured: false,
    ciTimedOut: false,
    limits: project.factoryLimits,
    tuning,
    largeChange,
    areas: ports.areas(project.id),
    now: ports.now().toISOString(),
  }).checks.filter((x) => PREFLIGHT_CHECKS.has(x.name));
}

/** The first answer for a change with failures: each with its fix, and how to open anyway. */
function refusal(failures: readonly MergeCheck[], sessionId: string): string {
  const lines = failures.map((x) =>
    x.name === "protected_paths"
      ? `- protected_paths: ${x.detail ?? ""}. This needs a person, not a fix: say so in the description; a person decides on the pull request.`
      : `- ${x.name}: ${x.detail ?? ""}.${x.name === "size" ? ` Split the change, or, when it can't be split, ask the project manager to allow it: \`allow_large_pull_request\` with session ${sessionId} and the reason. That carries over to the pull request.` : ""}`,
  );
  return [
    "Preflight (verification stage 0) found problems before the pull request exists. Nothing was committed, pushed or opened.",
    ...lines,
    "Fix what you can and call create_pull_request again. Calling it again with the same change and the same problems opens the pull request anyway, with them recorded.",
  ].join("\n");
}
