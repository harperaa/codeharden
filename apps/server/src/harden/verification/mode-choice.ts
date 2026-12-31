import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VerificationModeChange, type VerificationProjectSettings } from "@codeden/contracts";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";
import type { VerificationSettingsStore } from "./settings";

/**
 * Whether a person ever chose the mode for a project, and what (`docs/codeharden-verification-mode.md`,
 * "On by default"). Only a person's choice counts as one: with none, the mode is on.
 *
 * Settings written before `modeChosenAt` existed keep `mode: false` both for "switched off" and
 * for "never set" (any other setting, such as the CI names filled by code, wrote the whole
 * object). What tells them apart is the record: the switch has always appended `mode.changed`.
 */

export interface ModeChoice {
  mode: boolean;
  /** A person chose it. */
  chosen: boolean;
}

/** On, because nobody chose. */
const DEFAULT: ModeChoice = { mode: true, chosen: false };
/** It can't be told whether someone switched it off, so it isn't switched on for them. */
const UNKNOWN: ModeChoice = { mode: false, chosen: false };
/** Stands for a project with no settings, where an answer from the record is remembered. */
const NO_ENTRY = {};

/** The last `mode.changed` of the project in one set-aside record file, or null. Throws when unreadable. */
function lastInFile(path: string, projectId: string): boolean | null {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db
      .prepare(
        "SELECT data FROM records WHERE kind = 'mode.changed' AND project_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(projectId);
    return row ? VerificationModeChange.parse(JSON.parse(String(row.data))).mode : null;
  } finally {
    db.close();
  }
}

/** The record files a person set aside with "Start a new record", newest first. */
function setAsideFiles(recordFile: string): string[] {
  const dir = dirname(recordFile);
  const prefix = `${basename(recordFile)}.set-aside-`;
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && !/-(?:wal|shm|journal)$/.test(f))
    .sort()
    .reverse()
    .map((f) => join(dir, f));
}

/** The choice the record has, for settings that don't say: undated, or not there. */
function legacyChoice(db: VerificationRecordDb, projectId: string): ModeChoice {
  if (db.status().state !== "ok") return UNKNOWN;
  try {
    const last = db.records({ projectId, kinds: ["mode.changed"] }).at(-1);
    if (last?.kind === "mode.changed") return { mode: last.payload.mode, chosen: true };
    for (const file of setAsideFiles(db.file)) {
      const mode = lastInFile(file, projectId);
      if (mode !== null) return { mode, chosen: true };
    }
    return DEFAULT;
  } catch {
    return UNKNOWN;
  }
}

/** Reads each project's choice, remembering the record's answer while its settings don't change. */
export class ModeChoices {
  private readonly legacy = new Map<string, { entry: object; choice: ModeChoice }>();

  constructor(
    private readonly settings: VerificationSettingsStore,
    private readonly db: VerificationRecordDb,
  ) {}

  of(projectId: string): ModeChoice {
    // An unreadable file may hold an "off": nothing is switched on over it.
    if (this.settings.problem() !== null) return UNKNOWN;
    // No entry isn't "nobody chose": the file may have been deleted, or written anew after it
    // couldn't be read. The record still has a choice made before that.
    const stored = this.settings.stored(projectId);
    const entry = stored ?? NO_ENTRY;
    if (stored?.modeChosenAt) return { mode: stored.mode, chosen: true };
    // Only a person ever stored "on".
    if (stored?.mode) return { mode: true, chosen: true };
    const known = this.legacy.get(projectId);
    if (known?.entry === entry) return known.choice;
    const choice = legacyChoice(this.db, projectId);
    if (choice !== UNKNOWN) this.legacy.set(projectId, { entry, choice });
    return choice;
  }
}

/** The settings with a person's choice in them. */
export function withChoice(
  settings: VerificationProjectSettings,
  mode: boolean,
  now: Date,
): VerificationProjectSettings {
  return { ...settings, mode, modeChosenAt: now.toISOString() };
}

/**
 * Once per project: an inbox message that the mode is on by default and where to switch it off.
 * Told only while it is in effect and nobody chose; remembered in the settings, so clearing the
 * inbox doesn't bring it back.
 */
export function noticeDefaultOn(
  ports: VerificationPorts,
  settings: VerificationSettingsStore,
  projectId: string,
  projectName: string,
): boolean {
  const current = settings.project(projectId);
  if (current.modeNoticeAt !== null || !ports.message) return false;
  ports.message({
    id: `harden-verification-default-on:${projectId}`,
    projectId,
    title: `Verification is on for ${projectName}`,
    body: "Every pull request this project's sessions open outside the factory is now verified: CI, tests, an independent review and fix rounds. Each pull request's review, and each fix round, now uses your provider quota. The Verification page shows each one, with every check GitHub reports on it. Verification is on by default in software and dark factory projects; nobody had chosen for this one. To switch it off, use the Verification mode switch in the strip above this project's PM thread.",
  });
  const now = ports.now();
  settings.setProject(projectId, { ...current, modeNoticeAt: now.toISOString() }, now);
  return true;
}
