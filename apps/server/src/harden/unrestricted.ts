import { readJsonFile, writeJsonFile } from "../json-file";
import { badRequest } from "../services/errors";

/**
 * CodeHarden does not offer the Unrestricted permission level (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 *
 * Upstream's level approves every risky action a session asks about, outside its worktree too,
 * except what every level asks about. CodeHarden keeps Full as the highest level:
 *
 * - Saving it as the Settings default or as a project's level is refused with a clear message.
 * - A session asked to start at it starts at Full, and its start record says so.
 * - Changing a session to it is refused.
 * - A stored value (an older build, a hand-edited file or database) is read as Full.
 *
 * Duck-typed: every function takes the level as a plain value, so this module is the same
 * before and after a contracts schema that names the level.
 */

/** The level CodeHarden does not offer, as upstream stores it. */
export const HARDEN_UNRESTRICTED = "unrestricted";

/** What it runs as instead. */
export const HARDEN_UNRESTRICTED_RUNS_AS = "full";

/** The error code of a refused request. */
export const HARDEN_UNRESTRICTED_CODE = "unrestricted_not_offered";

/** Why a request for the level is refused (and why a session that asked for it runs at Full). */
export const HARDEN_UNRESTRICTED_REFUSED =
  "CodeHarden does not offer the Unrestricted permission level: choose Full or lower.";

/** Whether `level` is the level CodeHarden does not offer. */
export function isHardenUnrestricted(level: unknown): boolean {
  return level === HARDEN_UNRESTRICTED;
}

/** `level`, with Unrestricted read as Full. Anything else is returned as it is. */
export function hardenLevel<T>(level: T): T {
  return (isHardenUnrestricted(level) ? HARDEN_UNRESTRICTED_RUNS_AS : level) as T;
}

/** Throws a 400 when `level` is Unrestricted; for a settings default, a project or a session. */
export function hardenRefuseLevel(level: unknown): void {
  if (isHardenUnrestricted(level)) {
    throw badRequest(HARDEN_UNRESTRICTED_REFUSED, HARDEN_UNRESTRICTED_CODE);
  }
}

/**
 * The reason for upstream's check of whether a session may run Unrestricted
 * (`unrestrictedRefused` in `services/sessions/permissions.ts`, which arrives with upstream
 * 0.13.4): always refused, so every session asked to run at it runs at Full.
 */
export function hardenUnrestrictedRefused(): string {
  return HARDEN_UNRESTRICTED_REFUSED;
}

/**
 * A stored row, an entity or a start request with a level: the same object when its level isn't
 * Unrestricted, else a copy whose level is Full.
 */
export function hardenAtMostFull<T extends { autonomy?: unknown }>(value: T): T {
  if (!isHardenUnrestricted(value.autonomy)) return value;
  return { ...value, autonomy: HARDEN_UNRESTRICTED_RUNS_AS } as T;
}

/** What a session's start record keeps when it was asked for Unrestricted and runs at Full. */
export interface HardenLevelNote {
  requested: string;
  runsAs: string;
  reason: string;
}

/**
 * Start-record fields for a start that asked for `requested`: a note when it was Unrestricted
 * (the session runs at Full), nothing otherwise.
 */
export function hardenLevelMeta(requested: unknown): { hardenLevel?: HardenLevelNote } {
  if (!isHardenUnrestricted(requested)) return {};
  return {
    hardenLevel: {
      requested: HARDEN_UNRESTRICTED,
      runsAs: HARDEN_UNRESTRICTED_RUNS_AS,
      reason: HARDEN_UNRESTRICTED_REFUSED,
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Raw settings JSON with `autonomy.default` read as Full when Unrestricted; else as it is. */
export function hardenRawSettingsLevel(raw: unknown): unknown {
  if (!isObject(raw) || !isObject(raw.autonomy)) return raw;
  if (!isHardenUnrestricted(raw.autonomy.default)) return raw;
  return { ...raw, autonomy: { ...raw.autonomy, default: HARDEN_UNRESTRICTED_RUNS_AS } };
}

/**
 * Run before the settings file is loaded: a stored Unrestricted default is written back as
 * Full, so the store neither runs at it nor (with a schema that doesn't name it) resets the
 * whole file. Nothing else in the file changes; a missing or unreadable file is left alone.
 */
export function hardenSettingsFileLevel(file: string): void {
  const raw = readJsonFile(file);
  const next = hardenRawSettingsLevel(raw);
  if (next !== raw) writeJsonFile(file, next);
}
