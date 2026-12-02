import { join } from "node:path";
import {
  HardenSandboxesSettings,
  PROD_PREVIEW_COPY_UNAVAILABLE,
  PROD_PREVIEW_SENSITIVE_GLOBS,
  type ProdPreviewOption,
  type Project,
  type Session,
} from "@codeden/contracts";
import { readJsonFile } from "../../json-file";
import { protectedPaths } from "../dashboard/sensitive";
import type { MigrationEntry } from "./commit-facts";
import { appliedMigrations, compareMigrations, type MigrationCompat } from "./compat";
import { NO_LOCAL_CONFIRM } from "./confirm";
import { diskRefusal } from "./copy-db";
import { copyRefusal } from "./copy-home";
import { credentialsRefusal, type IssueTrust } from "./eligibility";
import type { GitFacts } from "./git-facts";
import type { HomeNote } from "./home";

/**
 * What the confirmation offers (`ProdPreviewPlan`), from facts the service gathered: which homes
 * can be used and why not, and what to know about each. The same answers decide a start.
 */

const yes = (notes: string[] = []): ProdPreviewOption => ({ available: true, reason: null, notes });
const no = (reason: string): ProdPreviewOption => ({ available: false, reason, notes: [] });

/** Why the credentials option is off until a person switches it on (Settings › Dev previews). */
export const CREDENTIALS_SETTING_OFF =
  "The credentials option is off. It can be switched on in Settings › Dev previews, after reading what it means.";

export interface PlanFacts {
  appHome: string;
  previewDir: string;
  session: Session;
  project: Project | undefined;
  git: GitFacts;
  /** The approved commit's migrations (`apps/server/drizzle/`), or null when unreadable. */
  branchMigrations: MigrationEntry[] | null;
  kept: HomeNote | null;
  /**
   * The kept home's database's migrations (`keptMigrations`, read in a worker): "absent" when it
   * has none (it never started), null when it couldn't be read, which refuses the kept home.
   */
  keptApplied: MigrationEntry[] | null | "absent";
  /** The issue's author trust, when the session is on an issue (null: couldn't be checked). */
  issue: IssueTrust | null;
  /** This app's secret store is the OS keychain (not memory). */
  keychain: boolean;
  /** The credentials option is switched on in the settings. */
  credentialsOption: boolean;
  /** This computer can show the dialog a start with credentials must be allowed in. */
  localConfirm: boolean;
  /**
   * The project's recorded repository isn't the one it was first recorded with, nor one a person
   * confirmed since.
   */
  repositoryChanged: boolean;
  /** A copy of your setup may be made (`HARDEN_PROD_PREVIEW_COPY_AVAILABLE`; off). */
  copyAvailable: boolean;
}

export interface PlanOptions {
  migrations: MigrationCompat;
  empty: ProdPreviewOption;
  copy: ProdPreviewOption;
  kept: ProdPreviewOption;
  credentials: ProdPreviewOption;
  protectedChanged: string[] | null;
}

/** The cloud backends switched on in the installed home's Sandboxes settings. */
function billingBackends(appHome: string): string[] {
  const parsed = HardenSandboxesSettings.safeParse(
    readJsonFile(join(appHome, "harden-sandboxes.json")),
  );
  if (!parsed.success) return [];
  return Object.entries(parsed.data.backends)
    .filter(([, b]) => (b as { enabled?: boolean } | undefined)?.enabled === true)
    .map(([id]) => id);
}

/**
 * Protected among `changed`: the project's, the always-protected ones and the sensitive ones.
 * `sensitiveChanged`: git's own answer to whether a sensitive path changed (`GitFacts`); when it
 * says one did and the list names none, or it couldn't answer, what changed can't be told (null).
 */
export function protectedAmong(
  changed: string[] | null,
  project: Project | undefined,
  sensitiveChanged: boolean | null = false,
) {
  if (changed === null || sensitiveChanged === null) return null;
  const listed = protectedPaths(changed, [
    ...(project?.factoryLimits.protectedPaths ?? []),
    ...PROD_PREVIEW_SENSITIVE_GLOBS,
  ]);
  return sensitiveChanged && listed.length === 0 ? null : listed;
}

export function planOptions(facts: PlanFacts): PlanOptions {
  const branch = facts.branchMigrations;
  const migrations = compareMigrations(
    appliedMigrations(join(facts.appHome, "codeden.db")),
    branch,
  );
  const protectedChanged = protectedAmong(
    facts.git.changed,
    facts.project,
    facts.git.sensitiveChanged,
  );

  const empty = yes([
    "Nothing of yours: the preview starts with the first-run setup. A project you add there is a folder it works in directly: its sessions make worktrees and branches in that repository.",
  ]);

  let copy: ProdPreviewOption;
  const refusal =
    copyRefusal(facts.appHome) ?? diskRefusal(join(facts.appHome, "codeden.db"), facts.appHome);
  if (!facts.copyAvailable) copy = no(PROD_PREVIEW_COPY_UNAVAILABLE);
  else if (refusal) copy = no(`${refusal} Use an empty home.`);
  else if (migrations.result !== "same" && migrations.result !== "ahead") {
    copy = no(migrations.message ?? "The database can't be copied for this branch.");
  } else {
    const notes = [
      "Your projects and settings, as they are now. Each project that is a git repository is cloned into the preview's folder, so nothing it does reaches your checkout; pushes go to the project's own remote.",
      "Automations come paused and every project in manual mode (the factory off). No project polls GitHub or wakes its project manager until you turn its automatic work on in the preview's Settings › Dev previews. Sessions aren't copied.",
    ];
    if (migrations.message) notes.push(migrations.message);
    const billing = billingBackends(facts.appHome);
    if (billing.length > 0) {
      notes.push(
        `Sandboxes it makes (${billing.join(", ")}) bill your account and count in its own ledger, which starts at $0: your installed app's spending cap doesn't see them.`,
        "A runner image it prepares for a cloud backend stays on your account after the preview is deleted, until it expires. It never deletes your installed app's images.",
      );
    }
    copy = yes(notes);
  }

  let kept: ProdPreviewOption;
  if (!facts.kept) kept = no("No home was kept from a previous run.");
  else if (facts.kept.credentials) kept = no("A home that had your credentials is never kept.");
  else if (facts.kept.mode === "copy" && !facts.copyAvailable) {
    kept = no(PROD_PREVIEW_COPY_UNAVAILABLE);
  } else {
    // A kept home that never started has no database: nothing to compare. One that is there must
    // be readable ("unknown" otherwise, which refuses).
    const fresh = facts.keptApplied === "absent";
    const keptCompat = compareMigrations(
      facts.keptApplied === "absent" ? null : facts.keptApplied,
      branch,
    );
    if (!fresh && keptCompat.result !== "same" && keptCompat.result !== "ahead") {
      kept = no(keptCompat.message ?? "The kept home's database can't be opened by this branch.");
    } else
      kept = yes([
        `Kept from ${facts.kept.at} (${facts.kept.mode === "copy" ? "a copy of your setup" : "an empty home"}).`,
        "Automatic work from GitHub starts off again for every project. Project modes and automations stay as you left them in the preview: check them before you turn anything on there.",
      ]);
  }

  let credentials: ProdPreviewOption;
  const why = credentialsRefusal(facts.session, facts.session.issue ? facts.issue : null);
  if (!facts.copyAvailable) credentials = no(PROD_PREVIEW_COPY_UNAVAILABLE);
  else if (!facts.localConfirm) credentials = no(NO_LOCAL_CONFIRM);
  else if (!facts.credentialsOption) credentials = no(CREDENTIALS_SETTING_OFF);
  else if (!copy.available) credentials = no("Only with a copy of your setup.");
  else if (!facts.keychain) {
    credentials = no(
      "This app keeps its credentials in memory, not in the keychain, so a preview can't read them.",
    );
  } else if (why) credentials = no(why);
  else if (facts.git.originMismatch) {
    credentials = no(
      `This worktree's origin isn't the project's repository as the app recorded it (${facts.git.baseRepository ?? "none"}), so what the branch changes can't be told. If you didn't change origin yourself, something in a session did: find out what before you use your credentials here.`,
    );
  } else if (facts.repositoryChanged) {
    credentials = no(
      `The project's recorded repository (${facts.git.baseRepository ?? "none"}) isn't the one it was first recorded with, and nobody confirmed it on this computer, so what the branch changes can't be told against it.`,
    );
  } else if (facts.git.changed === null) {
    credentials = no(
      "What this branch changes couldn't be told (the base couldn't be read from the project's repository, or a check failed), so it can't run with your credentials.",
    );
  } else {
    credentials = yes([
      "After Allow and start, a dialog on this computer's screen asks again: the preview starts only when you choose Allow there.",
      "Only the built app gets them, when it starts: install and build never do. The app's own code only reads them, but code on this branch can do anything you can, your keychain and your sign-ins included. Anything the preview pushes, comments or opens on GitHub, and any sandbox it makes, is real and under your account.",
    ]);
  }
  return { migrations, empty, copy, kept, credentials, protectedChanged };
}
