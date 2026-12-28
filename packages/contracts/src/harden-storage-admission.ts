import { z } from "zod";

/**
 * Whether new worktrees may be made now, for Settings → Storage & runners and the inbox (#224).
 * The server checks free disk space against the reserve and the workspaces' total against the
 * budget before every new worktree (`apps/server/src/harden/storage-admission.ts`).
 * - `ok`: starts go ahead.
 * - `blocked`: starts are refused and wait in the queue (free space under the reserve, or the
 *   total at a budget the person set).
 * - `over_default_budget`: the total is at the default budget, which nobody set: starts go
 *   ahead, and the person is told so they can set a budget or free space.
 */
export const StorageAdmissionState = z.enum(["ok", "blocked", "over_default_budget"]);
export type StorageAdmissionState = z.infer<typeof StorageAdmissionState>;

/** `GET /api/execution/storage/admission`: read from the last measurement, never measured for it. */
export const StorageAdmission = z.object({
  state: StorageAdmissionState,
  /** Why starts are refused or warned about; null when `ok`. */
  reason: z.string().nullable(),
  /** The workspaces' last measured total, each hard-linked file once; null before the first. */
  totalBytes: z.number().nonnegative().nullable(),
  /** When that total was measured. */
  measuredAt: z.iso.datetime().nullable(),
  budgetGiB: z.number().positive(),
  /** Whether a person set the budget (`HardenSettings.storageBudgetSet`); only then is it enforced. */
  budgetSet: z.boolean(),
  freeBytes: z.number().nonnegative(),
  reserveGiB: z.number().nonnegative(),
  /** Queued sessions waiting on storage or a runner (`workspace.waiting`, sign-ins excluded). */
  waiting: z.number().int().nonnegative(),
  /** Sessions left in `starting` with no start in flight (a server restart in the middle of it). */
  orphaned: z.number().int().nonnegative(),
});
export type StorageAdmission = z.infer<typeof StorageAdmission>;

/** `POST /api/execution/storage/retry-waiting`: what "Retry waiting sessions" started. */
export const RetryWaitingResult = z.object({
  /** Queued sessions started again now. */
  retried: z.number().int().nonnegative(),
  /** Sessions left in `starting` that were launched again. */
  relaunched: z.number().int().nonnegative(),
});
export type RetryWaitingResult = z.infer<typeof RetryWaitingResult>;

/** The one inbox item (`storage_blocked`) while starts are refused or warned about for storage. */
export const HARDEN_STORAGE_INBOX_ID = "inbox:harden:storage-admission";
