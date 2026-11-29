import type {
  HardenGitConfigEntry,
  RunnerCommandOf,
  RunnerCommandResult,
} from "@codeden/contracts";

/**
 * The push rule for a sandbox's runner (`docs/codeharden-cloud-sandboxes.md` §9.5, phase C6): a
 * push the server sends a runner in a sandbox goes out only for the session's own branch, never
 * the default branch (nor `main` or `master` in any case), with no force, no tag, no delete and
 * no other refspec, to `origin` only, and only while `origin` is the project's own URL with no
 * rewrite in the clone's git configuration. A pure function: `push-guard.ts` gathers its input.
 * It is a second layer: the push shares its sandbox with the agent, so branch protection on
 * GitHub is the real boundary.
 */

export type GitPush = RunnerCommandOf<"git.push">;
export type GitInspect = RunnerCommandResult<"harden.git.inspect">;

export interface PushRuleInput {
  command: GitPush;
  /** The session's own branch, the one it was created with; null when it has none. */
  sessionBranch: string | null;
  /** Every name the default branch goes by (the project's, the session's base, GitHub's). */
  defaultBranches: readonly (string | null | undefined)[];
  /** The project's URL, as the server cloned it: `https://github.com/<owner>/<repo>.git`. */
  expectedUrl: string;
  inspect: GitInspect;
}

export type PushRuleResult = { ok: true; command: GitPush } | { ok: false; reason: string };

/** Always refused, whatever the default branch is called. */
const ALWAYS_REFUSED = ["main", "master"];

/** Hooks git runs on the pushing side while the push's credential is in its environment. */
const PUSH_HOOKS = new Set(["pre-push", "reference-transaction"]);

const refuse = (reason: string): PushRuleResult => ({ ok: false, reason });

/** Why `name` isn't one plain branch name, or null when it is. */
function refspecProblem(name: string): string | null {
  if (/\s/.test(name)) return "it names more than one refspec";
  if (name.startsWith("+")) return "it is a force refspec";
  if (name.startsWith(":")) return "it is a delete";
  if (name.includes(":")) return "it is a refspec, not a branch";
  if (/^refs\/tags\//i.test(name) || /^tags?\//i.test(name)) return "it is a tag";
  if (/^refs\//i.test(name)) return "it is a ref, not a branch";
  if (name.startsWith("-")) return "it is an option";
  if (
    !/^[A-Za-z0-9._/-]+$/.test(name) ||
    name.includes("..") ||
    name.includes("//") ||
    name.endsWith("/") ||
    name.endsWith(".") ||
    name.endsWith(".lock") ||
    name === "@" ||
    name === "HEAD"
  ) {
    return "it isn't a plain branch name";
  }
  return null;
}

const truthy = (value: string) => /^(true|yes|on|1)$/i.test(value.trim()) || value.trim() === "";

/** Why the clone's configuration makes the push go somewhere, or carry something, else. */
function configProblem(
  config: readonly HardenGitConfigEntry[],
  expectedUrl: string,
): string | null {
  const expected = expectedUrl.toLowerCase();
  const clone = (e: HardenGitConfigEntry) => e.scope === "local" || e.scope === "worktree";
  for (const entry of config) {
    const key = entry.key.toLowerCase();
    if (/^url\..+\.(insteadof|pushinsteadof)$/.test(key)) {
      // Any rewrite in the clone's own files; elsewhere, any that applies to this push's URL.
      if (clone(entry) || expected.startsWith(entry.value.toLowerCase())) {
        return `the clone's git config rewrites URLs (${entry.key})`;
      }
    }
  }
  const get = (key: string) => config.filter((e) => e.key.toLowerCase() === key);
  if (get("remote.origin.pushurl").length > 0) {
    return "the clone's git config gives origin a different push URL";
  }
  const urls = get("remote.origin.url").map((e) => e.value);
  if (urls.length !== 1 || urls[0] !== expectedUrl) {
    return "origin isn't the project's own URL in the clone's git config";
  }
  if (get("remote.origin.mirror").some((e) => truthy(e.value))) {
    return "the clone's git config makes origin a mirror";
  }
  if (get("push.followtags").some((e) => truthy(e.value))) {
    return "the clone's git config would push tags with it";
  }
  const recurse = get("push.recursesubmodules").some(
    (e) => !/^(no|false|check|off|0)$/i.test(e.value.trim()),
  );
  if (recurse || get("submodule.recurse").some((e) => truthy(e.value))) {
    return "the clone's git config would push submodules with it";
  }
  for (const entry of config) {
    const key = entry.key.toLowerCase();
    if (/^http\.(.+\.)?proxy$/.test(key) || /^http\.(.+\.)?(sslcainfo|sslcapath)$/.test(key)) {
      return `the clone's git config changes how it reaches GitHub (${entry.key})`;
    }
    if (/^http\.(.+\.)?sslverify$/.test(key) && !truthy(entry.value)) {
      return `the clone's git config turns off certificate checks (${entry.key})`;
    }
  }
  if (get("core.hookspath").length > 0) return "the clone's git config moves its hooks";
  return null;
}

/** The push to send, with the session's branch named; or why it is refused. */
export function pushRule(input: PushRuleInput): PushRuleResult {
  const { command } = input;
  if (command.remote !== undefined && command.remote !== "origin") {
    return refuse(`Pushes from a sandbox go to origin only, not ${command.remote}`);
  }
  if (command.forceWithLease) return refuse("Force pushes from a sandbox are refused");
  const own = input.sessionBranch;
  if (!own) return refuse("This session has no branch of its own to push from a sandbox");
  const branch = command.branch ?? own;
  const shape = refspecProblem(branch);
  if (shape) return refuse(`Refused to push "${branch}" from a sandbox: ${shape}`);
  const defaults = new Set(
    [...input.defaultBranches, ...ALWAYS_REFUSED]
      .filter((b): b is string => typeof b === "string" && b.length > 0)
      .map((b) => b.toLowerCase()),
  );
  if (defaults.has(branch.toLowerCase())) {
    return refuse(
      `A sandbox never pushes ${branch}: it is the default branch (or main or master). Push the session's own branch and open a pull request`,
    );
  }
  if (branch !== own) {
    return refuse(`Only the session's own branch ${own} is pushed from a sandbox, not ${branch}`);
  }
  const hook = input.inspect.hooks.find((h) => PUSH_HOOKS.has(h));
  if (hook) return refuse(`Refused to push from a sandbox: the clone has a ${hook} hook`);
  const config = configProblem(input.inspect.config, input.expectedUrl);
  if (config) return refuse(`Refused to push from a sandbox: ${config}`);
  return { ok: true, command: { ...command, remote: "origin", branch } };
}
