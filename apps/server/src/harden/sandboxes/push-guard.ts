import type { Project, RunnerCommand, RunnerRecord, Session } from "@codeden/contracts";
import type { RunnerClient } from "../../runner/client";
import { ServiceError } from "../../services/errors";
import { githubCloneUrl } from "../../services/git-broker";
import { sessionWorkdir } from "../../services/sessions/workdir";
import { type GitPush, pushRule } from "./push-rule";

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
 * runner for the clone's git configuration and hooks, and sends the push only when `pushRule`
 * allows it, naming the session's branch. A runner that isn't a session's sandbox gets no push.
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
  const inspect = await client.request({ name: "harden.git.inspect", cwd: command.cwd }, 30_000);
  const result = pushRule({
    command,
    sessionBranch: session.branch,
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
  return result.command;
}
