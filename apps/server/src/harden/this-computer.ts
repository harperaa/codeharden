import { isLocalGitProject, type Project, parseGithubPrId } from "@codeden/contracts";
import type { MiddlewareHandler } from "hono";
import { isRemoteRequest } from "../security";
import { forbidden } from "../services/errors";
import {
  type CurrentLevels,
  mayCarryLevel,
  setsUnrestricted,
  UNRESTRICTED_HERE_MESSAGE,
} from "./unrestricted-here";

/**
 * Settings and actions CodeHarden takes only from the computer running it, never from a paired
 * device (phone, tablet, another computer through network access). Upstream asks the same for
 * its private-runner settings; the fork adds the ones below. Mounted once at the top of the API
 * (`routes/api.ts`). Before upstream 0.8 these routes and most of these settings don't exist:
 * the guard is then a no-op for them.
 */

/** Worktree settings a paired device can't change (upstream 0.8+: where agents run, cleanup). */
export const THIS_COMPUTER_WORKTREE_SETTINGS = [
  "remoteOnly",
  "factoryBoxBackups",
  "cleanup",
  "afterDays",
  "retireBranches",
] as const;

/**
 * Actions a paired device can't take: pause, wake, back up or delete workspaces; CLI installs; the
 * factory tutorial (upstream 0.14+), which makes a project and runs its app here. Reading the
 * tutorial is one of them, since that also moves it on.
 */
export const THIS_COMPUTER_ACTIONS: readonly { method: string; path: string }[] = [
  { method: "POST", path: "/execution/storage" },
  { method: "POST", path: "/setup/cli-updates" },
  { method: "GET", path: "/tutorial" },
  { method: "POST", path: "/tutorial/open" },
  { method: "POST", path: "/tutorial/answer" },
];

export const THIS_COMPUTER_MESSAGE = "Change this on the computer running CodeHarden.";

/** What a paired device reads when it tries to decide about work kept on this computer. */
export const THIS_COMPUTER_LOCAL_WORK_MESSAGE =
  "This project's work is kept on the computer running CodeHarden. Merge, close or undo it there.";

/** The routes that decide about a pull request (`<projectId>:<number>`, upstream 0.16+). */
const PULL_REQUEST_DECISION = /^\/prs\/([^/]+)\/(?:merge|close|undo)$/;

/**
 * The project whose pull request a request merges, closes or undoes; null for any other request.
 * A paired device can't do that in a project without GitHub, where it changes the person's own
 * repository on this computer. In a GitHub project it can merge, as before.
 */
export function pullRequestDecisionProject(method: string, path: string): string | null {
  const id = method === "POST" ? PULL_REQUEST_DECISION.exec(path)?.[1] : undefined;
  if (!id) return null;
  return parseGithubPrId(decoded(id))?.projectId ?? null;
}

/** A path parameter as the route handler reads it. */
function decoded(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    return param;
  }
}

/** The API path without its `/api` mount, so the guard works mounted or not (tests). */
function apiPath(path: string): string {
  return path.startsWith("/api/") ? path.slice("/api".length) : path;
}

/**
 * CodeHarden's own settings a paired device can't change (`settings.harden`): what the factory's
 * app preview may run on this computer, whether it moves the person's own checkout, whether
 * Antigravity CLI may run, and whether agent CLIs may use a repository's own agent config.
 */
export const THIS_COMPUTER_HARDEN_SETTINGS = [
  "factoryAppPreview",
  "factoryCheckoutFollows",
  "antigravity",
  "antigravityWorkspaceConfig",
] as const;

/** Whether a settings patch changes one of the guarded settings. */
export function changesThisComputerSettings(patch: unknown, current: unknown): boolean {
  return (
    changesIn(patch, current, "worktrees", THIS_COMPUTER_WORKTREE_SETTINGS) ||
    changesIn(patch, current, "harden", THIS_COMPUTER_HARDEN_SETTINGS)
  );
}

function changesIn(
  patch: unknown,
  current: unknown,
  section: string,
  keys: readonly string[],
): boolean {
  const wanted = objectAt(patch, section);
  if (!wanted) return false;
  const now = objectAt(current, section) ?? {};
  return keys.some(
    (key) => key in wanted && JSON.stringify(wanted[key]) !== JSON.stringify(now[key]),
  );
}

function objectAt(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const inner = (value as Record<string, unknown>)[key];
  return inner && typeof inner === "object" && !Array.isArray(inner)
    ? (inner as Record<string, unknown>)
    : undefined;
}

/**
 * The guard. `settings` reads the current settings (compared with a patch, so a paired device
 * may still save a form that leaves these values as they are). `levels` does the same for the
 * Unrestricted permission level (`./unrestricted-here`). The JSON body is read through Hono's
 * request, which keeps it for the route handler. `projects` tells whose work is kept here.
 */
export function hardenThisComputer(
  settings: () => unknown,
  levels: CurrentLevels,
  projects: () => readonly Pick<Project, "id" | "kind" | "isGitRepo">[],
): MiddlewareHandler {
  return async (c, next) => {
    if (!isRemoteRequest(c)) return next();
    const path = apiPath(c.req.path);
    // Hono answers a HEAD with the GET route, which then runs just the same.
    const method = c.req.method === "HEAD" ? "GET" : c.req.method;
    if (THIS_COMPUTER_ACTIONS.some((a) => a.method === method && a.path === path)) {
      throw forbidden(THIS_COMPUTER_MESSAGE);
    }
    const decidedIn = pullRequestDecisionProject(method, path);
    if (decidedIn && projects().some((p) => p.id === decidedIn && isLocalGitProject(p))) {
      throw forbidden(THIS_COMPUTER_LOCAL_WORK_MESSAGE);
    }
    if (mayCarryLevel(method, path)) {
      const body: unknown = await c.req.json().catch(() => undefined);
      if (setsUnrestricted(method, path, body, levels)) throw forbidden(UNRESTRICTED_HERE_MESSAGE);
    }
    if (method === "PATCH" && path === "/settings") {
      const patch: unknown = await c.req.json().catch(() => undefined);
      if (changesThisComputerSettings(patch, settings())) throw forbidden(THIS_COMPUTER_MESSAGE);
    }
    return next();
  };
}
