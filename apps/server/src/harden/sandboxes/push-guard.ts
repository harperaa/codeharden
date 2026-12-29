import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type HardenGitPushCommand,
  HardenPushBranch,
  HardenPushUrl,
  hardenPushWindowMs,
  type Project,
  type RunnerCommand,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import type { RunnerClient } from "../../runner/client";
import { ServiceError } from "../../services/errors";
import { githubCloneUrl } from "../../services/git-broker";
import { sessionWorkdir } from "../../services/sessions/workdir";
import { type GitPush, pushRule } from "./push-rule";
import { sessionBranchProblem } from "./session-branch";

export interface PushGuardDeps {
  session(id: string): Session | undefined;
  project(id: string): Project | undefined;
  /** Where the server clones a project from (its git broker's); the GitHub URL by default. */
  cloneUrl?: (project: Project) => Promise<string | null>;
  /** The default branch GitHub reported for the project, when it was read (`protection.ts`). */
  githubDefault(projectId: string): string | null;
  log?: (message: string) => void;
}

/** The refusal a person (or the agent's tool call) sees for a push the rule doesn't allow. */
function refused(reason: string): ServiceError {
  return new ServiceError(403, "sandbox_push_refused", reason);
}

/**
 * The push rule in front of every push the server sends a sandbox's runner (§9.5): the
 * brokered push of `create_pull_request`, the workbench's push, and any later one, since it sits
 * where every command to that runner passes (`runner-hooks.ts`). It reads the session and the
 * project from the server's own records (the runner record says whose sandbox it is), asks the
 * runner for the clone's git configuration and hooks, and only when `pushRule` allows it sends
 * `harden.git.push` in its place: the project's literal URL, the session's own branch as the
 * server assigned it (`session-branch.ts`) and `<commit>:refs/heads/<that branch>`, pushed from a
 * git folder that reads nothing of the clone's (`apps/runner/src/harden/push.ts`). A runner that
 * isn't a session's sandbox gets no push.
 */
export async function guardSandboxPush(
  deps: PushGuardDeps,
  record: RunnerRecord,
  command: GitPush,
  client: Pick<RunnerClient, "request">,
): Promise<RunnerCommand> {
  // A runner the server didn't make as a sandbox (no sandbox name on its record) keeps upstream's
  // push, as the home runner does.
  if (!record.sandboxRef) return command;
  const session = record.sessionId ? deps.session(record.sessionId) : undefined;
  const project = session?.projectId ? deps.project(session.projectId) : undefined;
  if (!session || !project || project.kind !== "github") {
    throw refused("This runner isn't a session's sandbox: nothing is pushed from it");
  }
  if (command.cwd !== sessionWorkdir(session)) {
    throw refused("A sandbox pushes only from its session's own clone");
  }
  const expectedUrl =
    (await deps.cloneUrl?.(project)) ?? githubCloneUrl(project.github.owner, project.github.repo);
  const url = pushUrl(expectedUrl);
  if (!url) throw refused("The project's URL isn't one a sandbox pushes to");
  // With the session's own branch, the runner also sizes the push, which sizes its window (I-A).
  const own = HardenPushBranch.safeParse(session.branch);
  const inspect = await client.request(
    {
      name: "harden.git.inspect",
      cwd: command.cwd,
      ...(own.success ? { branch: own.data } : {}),
    },
    30_000,
  );
  const result = pushRule({
    command,
    sessionBranch: session.branch,
    branchProblem: sessionBranchProblem(session.id),
    defaultBranches: [
      project.defaultBranch,
      project.github.defaultBranch,
      session.baseBranch,
      deps.githubDefault(project.id),
    ],
    expectedUrl,
    inspect,
  });
  if (!result.ok) {
    deps.log?.(`sandboxes: [${record.id}] push refused: ${result.reason}`);
    throw refused(result.reason);
  }
  // Everything named by the server: the literal URL, the session's own branch as the remote's
  // ref, the brokered credential; nothing of the clone's configuration is read for it.
  const push: HardenGitPushCommand = {
    name: "harden.git.push",
    cwd: command.cwd,
    url,
    branch: result.branch,
    ...(command.setUpstream !== undefined ? { setUpstream: command.setUpstream } : {}),
    ...(command.credential ? { credential: command.credential } : {}),
    // A hard cap sized to the push: git is killed past it, and the token's rule comes off.
    // The longest is 5 minutes, and the sandbox's runner reports the size: an agent can always
    // get the longest (final review of the fixes, minor 5).
    timeoutMs: hardenPushWindowMs(inspect.pushBytes ?? null),
    // What the branch becomes, known before the window opens (the ref watch's attribution, F2).
    ...(inspect.commit ? { commit: inspect.commit } : {}),
  };
  return push;
}

/** The URL `harden.git.push` takes: the clone URL as it is, a local folder as a `file://` URL. */
function pushUrl(cloneUrl: string): string | null {
  const url = isAbsolute(cloneUrl) ? pathToFileURL(cloneUrl).href : cloneUrl;
  return HardenPushUrl.safeParse(url).success ? url : null;
}
