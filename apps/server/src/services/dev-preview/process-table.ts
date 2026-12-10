/**
 * Which running processes belong to a preview: the process-family rule (`familyOf`). Its one
 * implementation is the dev preview's shared engine in `@codeden/providers`
 * (`packages/providers/src/harden/dev-preview/process-table.ts`), which the runner uses for
 * previews in a sandbox too; the server reads it from here.
 */
export {
  bootTimeMs,
  familyOf,
  type Leader,
  type ProcessRow,
  parseProcessTable,
  processTable,
  startedAt,
  stillThere,
} from "@codeden/providers";
