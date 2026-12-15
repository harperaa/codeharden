/**
 * Running a project's confirmed command for a preview, and ending its processes by the
 * process-family rule. The implementation is the dev preview's shared engine in
 * `@codeden/providers` (`packages/providers/src/harden/dev-preview/process.ts`), which the
 * runner uses for previews in a sandbox too.
 */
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
} from "@codeden/providers";
