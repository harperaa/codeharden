/**
 * Verification's local test jobs (CodeHarden): the engine the server runs on this computer and
 * the runner runs in a sandbox (`harden.verify.*`).
 */
export { runsVitest, splitTestCommand, testArgv } from "./argv";
export {
  type GitResult,
  systemTestJobDeps,
  TestJob,
  type TestJobDeps,
  type TestJobSpec,
} from "./job";
export { failedFilesFromVitestJson } from "./report";
