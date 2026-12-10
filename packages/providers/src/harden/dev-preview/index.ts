/**
 * The dev preview's engine (CodeHarden, `docs/dev-preview.md`): running a confirmed command,
 * its prepare step, and ending its processes by the process-family rule. Shared by the server
 * (previews on this computer) and the runner (previews in a sandbox), so there is one copy of
 * each rule. Nothing here chooses a command: callers pass the one a person confirmed.
 */
export { endedAsNotInstalled } from "./failure-hint";
export { isListening, portIsFree } from "./listening";
export { type FolderSnapshot, PreparedStore, prepareDigest, snapshotFolder } from "./lockfile";
export { Preview, type PreviewDeps, type PreviewRegistry, type PreviewTarget } from "./preview";
export {
  killFamilyNow,
  type PreviewExit,
  type PreviewProcess,
  type ProcessOps,
  previewEnv,
  type SpawnPreview,
  type SpawnSpec,
  shellInvocation,
  spawnPreview,
  stopFamily,
  systemOps,
} from "./process";
export {
  bootTimeMs,
  familyOf,
  type Leader,
  type ProcessRow,
  parseProcessTable,
  parseProcStat,
  processTable,
  startedAt,
  stillThere,
} from "./process-table";
