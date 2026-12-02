import { existsSync } from "node:fs";
import {
  type DevPreviewRecommended,
  type DevPreviewSuggestion,
  HARDEN_DEV_PREVIEW_SCRIPT,
  hardenDevPreviewRecommended,
  type Project,
  type Session,
} from "@codeden/contracts";
import { isHardenWorkspace, isPlainFile, rootPackage } from "../harden/checkout";

/** Statuses in which an agent is at work: its preview is never stopped to make room. */
const BUSY: ReadonlySet<Session["status"]> = new Set(["queued", "starting", "running", "waiting"]);

export function sessionIsBusy(session: Session | undefined): boolean {
  return session !== undefined && BUSY.has(session.status);
}

/**
 * Why this session can't have a preview, or null when it can. A preview runs in the session's
 * own worktree on this computer, so a session without one has nowhere to run it. A session in a
 * sandbox the app manages (`inSandbox`) runs it there instead, in its clone, through its runner
 * (`sandbox-preview.ts`); a session on another runner (`sandboxed` alone) has none.
 */
export function sessionUnavailable(
  session: Session | undefined,
  project: Project | undefined,
  opts: { sandboxed: boolean; inSandbox?: boolean; exists?: (path: string) => boolean },
): string | null {
  if (!session) return "The session no longer exists.";
  if (session.role !== "agent") return "Only agent sessions have a preview of their own.";
  if (session.archivedAt) return "The session is archived.";
  if (session.status === "stopped") return "The session is stopped.";
  if (session.status === "failed") return "The session failed.";
  if (!project) return "The session's project no longer exists.";
  if (session.autonomy === "read_only") {
    return "Read-only sessions don't run a preview: it would install and build in their folder.";
  }
  if (opts.inSandbox) {
    // Its clone is in the sandbox, at the path its runner chose: nothing on this disk to check.
    return session.cwd ? null : "The session's workspace in its sandbox isn't there yet.";
  }
  if (opts.sandboxed) {
    return "This session runs on another runner, not in a sandbox the app manages, so it has no preview.";
  }
  if (!project.isGitRepo) {
    return "The project folder isn't a git repository, so sessions have no worktree of their own.";
  }
  if (!session.worktreePath) {
    return "This session works in the project folder, not in a worktree of its own.";
  }
  if (session.worktreeRemovedAt) {
    return "The session's worktree was cleaned up. Send it a message to bring it back.";
  }
  if (!(opts.exists ?? existsSync)(session.worktreePath)) {
    return "The session's worktree isn't there yet.";
  }
  return null;
}

/** The branch the PM thread's preview follows: the project's own setting, never a fixed name. */
export function previewBaseBranch(project: Project): string | null {
  return project.defaultBranch ?? (project.kind === "github" ? project.github.defaultBranch : null);
}

/**
 * Per lockfile, the dev command and the command that installs exactly what the lockfile says.
 * The first one found decides. `yarn install --frozen-lockfile` is the one form both Yarn 1 and
 * the later Yarn releases take: the later ones call it deprecated, print a warning and treat it
 * as their `--immutable`, which Yarn 1 doesn't know.
 */
const RUNNERS: [lockfile: string, command: string, prepare: string][] = [
  ["pnpm-lock.yaml", "pnpm dev", "pnpm install --frozen-lockfile"],
  ["yarn.lock", "yarn dev", "yarn install --frozen-lockfile"],
  ["bun.lock", "bun run dev", "bun install --frozen-lockfile"],
  ["bun.lockb", "bun run dev", "bun install --frozen-lockfile"],
  ["package-lock.json", "npm run dev", "npm ci"],
  ["npm-shrinkwrap.json", "npm run dev", "npm ci"],
];

/**
 * A dev command, and the prepare command that goes with it, to offer in the settings form and
 * in the switch's question. Only two facts are read from the repository: that a `dev` script
 * exists, and which lockfile is there. The suggested text is one of a few fixed commands, never
 * a string the repository wrote. Without a lockfile there is no prepare command to offer. It is
 * shown to the person and goes nowhere unless they save it.
 */
export function suggestDevCommand(projectPath: string): DevPreviewSuggestion | null {
  const dev = (rootPackage(projectPath)?.scripts as Record<string, unknown> | undefined)?.dev;
  if (typeof dev !== "string" || !dev.trim()) return null;
  // Only whether each is a plain file (`lstat`): nothing is opened.
  const runner = RUNNERS.find(([lockfile]) => isPlainFile(projectPath, lockfile));
  return {
    command: runner?.[1] ?? "npm run dev",
    prepareCommand: runner?.[2] ?? null,
    reason: "package.json has a dev script",
  };
}

/**
 * Whole settings to offer when the project folder is a checkout of this product's own
 * repository: its root package has the workspace's name, and the repository's dev command for a
 * preview is there as a plain file (a link doesn't count). Those two facts are all that is read
 * (`../harden/checkout.ts`, the one place a checkout is recognised); nothing is run, and the
 * offered values are the app's own constants (`hardenDevPreviewRecommended`), so no text from
 * the repository reaches a command.
 */
export function recommendDevPreview(projectPath: string): DevPreviewRecommended | null {
  if (!isHardenWorkspace(projectPath)) return null;
  if (!isPlainFile(projectPath, HARDEN_DEV_PREVIEW_SCRIPT)) return null;
  return hardenDevPreviewRecommended();
}
