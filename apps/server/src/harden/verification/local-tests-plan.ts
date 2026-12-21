import {
  VERIFICATION_FLAKY_ITEMS_MAX,
  VERIFICATION_LOCAL_FILES_MAX,
  type VerificationLocalJobResult,
  VerificationLocalPath,
  type VerificationLocalTestKind,
  type VerificationLocalTests,
} from "@codeden/contracts";

/**
 * Which local test commands a run's head gets (phase 4b, `docs/codeharden-verification-design.md`
 * §3.2, "Local tests" and the reuse table's `local_tests` row). Pure.
 *
 * - The full run is always the confirmed `test` command on the head: a run's `local_tests` passes
 *   only on it. Reuse never makes it green.
 * - Before it, `testRelated` runs first for the files changed since the last head whose `test`
 *   passed, plus the files that failed before, when the head descends from that one and no test or
 *   build configuration file changed. A failure there turns the check red sooner; a pass only
 *   lets the full run start.
 * - A failed job is run once more: its failing files alone when Vitest's report named them,
 *   otherwise the same job again. A pass on that retry is a flaky pass.
 */

/** How long one job may run before it counts as failed. */
export const LOCAL_TESTS_TIMEOUT_MS = 30 * 60_000;

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
]);

/**
 * A test or build configuration file: a change to one always means the whole `test` command,
 * never `testRelated` (`vitest.config.*`, `vitest.workspace.*`, `tsconfig*`, `package.json`,
 * lockfiles, the CI workflows).
 */
export function isTestConfigPath(path: string): boolean {
  const name = path.split("/").pop() ?? path;
  return (
    /^vitest\.(config|workspace)\./.test(name) ||
    /^vite\.config\./.test(name) ||
    /^tsconfig.*\.json$/.test(name) ||
    name === "package.json" ||
    LOCKFILES.has(name) ||
    path.startsWith(".github/workflows/")
  );
}

export type LocalPlan =
  /** No `test` command confirmed: the run has no `local_tests` check. */
  | { kind: "off" }
  | { kind: "skip"; reason: string }
  /** `fast`: the files `testRelated` runs for first; null: the full `test` alone. */
  | { kind: "run"; fast: string[] | null; why: string };

export interface LocalPlanInput {
  localTests: VerificationLocalTests;
  outside: boolean;
  headSha: string;
  /** The newest earlier head of this pull request whose `test` passed here; null: none. */
  lastPassedHead: string | null;
  /** The head descends from `lastPassedHead`; null when GitHub couldn't say. */
  descends: boolean | null;
  /** Files changed from `lastPassedHead` to the head; null when unknown (or too many). */
  changed: readonly string[] | null;
  /** The test files that failed on this pull request's last failed local run. */
  failedBefore: readonly string[];
}

export function planLocalTests(input: LocalPlanInput): LocalPlan {
  const { localTests } = input;
  if (!localTests.test) return { kind: "off" };
  if (input.outside) {
    return { kind: "skip", reason: "an outside pull request: its code doesn't run here" };
  }
  const full = (why: string): LocalPlan => ({ kind: "run", fast: null, why });
  if (!localTests.testRelated) return full("no related-tests command confirmed");
  if (!input.lastPassedHead || input.lastPassedHead === input.headSha) {
    return full("no earlier head passed the local tests");
  }
  if (input.descends !== true) return full("the head doesn't descend from the last passing one");
  if (!input.changed || input.changed.length === 0) return full("the changed files are unknown");
  if (input.changed.some(isTestConfigPath)) {
    return full("a test or build configuration file changed");
  }
  // The file names come from the pull request: one that isn't a plain relative path (it starts
  // with `-`, say) never becomes an argument, and the runner would refuse the whole job for it.
  if (!input.changed.every((p) => VerificationLocalPath.safeParse(p).success)) {
    return full("a changed file's name can't be passed to the related-tests command");
  }
  const files = [...new Set([...input.changed, ...input.failedBefore])];
  if (files.length > VERIFICATION_LOCAL_FILES_MAX) return full("too many changed files");
  return { kind: "run", fast: files, why: "related tests first, then the whole suite" };
}

/** The job a failed one is retried with: its failing files alone, else the same job again. */
export function retryOf(
  result: VerificationLocalJobResult,
  ran: { kind: VerificationLocalTestKind; files: readonly string[] },
): { kind: VerificationLocalTestKind; files: string[] } {
  if (result.failedFiles && result.failedFiles.length > 0) {
    return { kind: "test", files: [...result.failedFiles] };
  }
  return { kind: ran.kind, files: [...ran.files] };
}

/** What a flaky pass names: the files that failed first, else the command that was run again. */
export function flakyItemsOf(
  first: VerificationLocalJobResult,
  kind: VerificationLocalTestKind,
): string[] {
  const files = first.failedFiles ?? [];
  if (files.length > 0) return files.slice(0, VERIFICATION_FLAKY_ITEMS_MAX);
  return [kind === "test" ? "the whole test command" : "the related-tests command"];
}

/** The status text's note for flaky local tests ("1 flaky test recorded"); null when none. */
export function localFlakyNote(items: readonly string[]): string | null {
  if (items.length === 0) return null;
  return `${items.length} flaky test${items.length === 1 ? "" : "s"} recorded`;
}
