import {
  type GitCredential,
  type HardenGitPushCommand,
  isCloudBackendId,
  type Project,
  type RunnerCommand,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../../services/errors";
import type { SecurityHolds } from "../security-holds";
import type { HardenSandboxService } from "../wrapper";
import { canInject, type LaidRule, newPlaceholder, type PolicyLanes } from "./lanes";
import type { RefWatch, RefWindow } from "./ref-watch";

/**
 * The brokered GitHub token at the provider's proxy (`docs/codeharden-cloud-sandboxes.md` §9.5,
 * phase C8; the owner's decision, §14.2: "from the start"). For each clone, fetch or push in a
 * sandbox whose backend can inject, the runner's git gets a fresh random placeholder as the
 * brokered credential's password, through the same per-command credential it always had (an
 * inline helper fed from that one git process's environment; the push from a folder that reads no
 * git configuration, `apps/runner/src/harden/push.ts`), never a credential helper,
 * `http.extraHeader` or `url.*` in the clone. A rule laid over the sandbox's policy for the
 * operation's duration swaps the placeholder for the real token, only:
 * - on `github.com` (git's smart HTTP for `https://github.com/<owner>/<repo>.git` contacts only
 *   it: `info/refs`, then `git-upload-pack` or `git-receive-pack`, seen with a traced clone);
 * - for a request whose `authorization` header is exactly the placeholder's Basic credential;
 * - on the operation's own repository's paths and git's methods (GET, POST): reading for a clone
 *   or a fetch, `git-receive-pack` only for a push;
 * and it pins the request's `Host` to `github.com` (the firewall docs' guard against a fronted
 * `Host` header). The token is then in the sandbox's live policy at the provider for the
 * operation's duration, never in the sandbox, its saved configuration or the runner.
 */

const GITHUB = "github.com";

/** The repository of a GitHub https URL (`https://github.com/<owner>/<repo>[.git]`), or null. */
export function githubRepo(url: string | undefined): { owner: string; repo: string } | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== GITHUB) return null;
    if (parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash)
      return null;
    const match = /^\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(
      parsed.pathname,
    );
    return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : null;
  } catch {
    return null;
  }
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The `authorization` header git sends for a Basic credential. */
export function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

/** The rule for one operation, and the request that shows it is gone (GitHub's 401). */
export function githubRule(
  repo: { owner: string; repo: string },
  op: "read" | "write",
  credential: Pick<GitCredential, "username" | "password">,
  placeholder: string,
): LaidRule {
  const service = op === "write" ? "git-receive-pack" : "git-upload-pack";
  const base = `/${literal(repo.owner)}/${literal(repo.repo)}(?:\\.git)?`;
  const header = basicAuth(credential.username, placeholder);
  return {
    rule: {
      host: GITHUB,
      header: "authorization",
      equals: header,
      path: `^${base}/(?:info/refs|${service})$`,
      methods: ["GET", "POST"],
      set: { authorization: basicAuth(credential.username, credential.password), host: GITHUB },
    },
    // Through the rule a valid token reads the refs (200); unswapped, GitHub refuses the
    // placeholder (401), public repository or not (seen 2026-11-28).
    check: {
      url: `https://${GITHUB}/${repo.owner}/${repo.repo}.git/info/refs?service=git-upload-pack`,
      headers: { authorization: header },
      absentStatus: 401,
    },
  };
}

/** A command that carries a brokered git credential: what the broker may need to carry. */
export function brokeredCredential(command: RunnerCommand): GitCredential | undefined {
  if (command.name === "workspace.prepare" || command.name === "harden.git.push") {
    return command.credential;
  }
  return undefined;
}

export interface GitBrokerDeps {
  sandboxes: HardenSandboxService;
  lanes: PolicyLanes;
  session(id: string): Session | undefined;
  project(id: string): Project | undefined;
  /** The refs around each push window (final review, I-A); left out, none are read. */
  refs?: RefWatch;
  /** A held session's sandbox gets no GitHub token rule (F1); left out, none is held. */
  holds?: Pick<SecurityHolds, "assertNotHeld" | "refusal">;
  /**
   * Rejects after `ms`: a push's hard cap, after which the rule comes off whatever the runner
   * says. Tests give one they end themselves; real timers otherwise.
   */
  deadline?: (ms: number) => { promise: Promise<never>; cancel(): void };
  log?: (message: string) => void;
}

/** How long the server waits for the runner's answer beyond the push's own cap. */
export const PUSH_REPLY_MARGIN_MS = 5_000;

function realDeadline(ms: number): { promise: Promise<never>; cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServiceError(
            503,
            "sandbox_push_timeout",
            `The push didn't end within its ${Math.round(ms / 1000)} s window: the token's rule was taken off`,
          ),
        ),
      ms,
    );
    timer.unref?.();
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

/** Whether `repo` is the project's own GitHub repository (GitHub's names ignore case). */
function isProjectRepo(repo: { owner: string; repo: string }, project: Project): boolean {
  if (project.kind !== "github") return false;
  return (
    repo.owner.toLowerCase() === project.github.owner.toLowerCase() &&
    repo.repo.toLowerCase() === project.github.repo.toLowerCase()
  );
}

/** Carries each brokered git operation of a sandbox whose backend injects (see above). */
export class GitTokenBroker {
  constructor(private readonly deps: GitBrokerDeps) {}

  /**
   * Send `command` to the sandbox's runner. Without a credential, or on a backend that can't
   * inject (Docker, the scripted backend), it goes as before; otherwise with the placeholder, the
   * rule laid first and removed (and confirmed gone) after, whatever happened.
   */
  async carry(
    record: RunnerRecord,
    command: RunnerCommand,
    send: (command: RunnerCommand) => Promise<unknown>,
  ): Promise<unknown> {
    const credential = brokeredCredential(command);
    const backend =
      credential && record.sandboxRef && isCloudBackendId(record.backend)
        ? await this.deps.sandboxes.cloud.backend(record.backend)
        : undefined;
    if (!credential || !backend || !canInject(backend)) return send(command);
    const session = record.sessionId ? this.deps.session(record.sessionId) : undefined;
    const project = session?.projectId ? this.deps.project(session.projectId) : undefined;
    const url =
      command.name === "workspace.prepare"
        ? command.remoteUrl
        : command.name === "harden.git.push"
          ? command.url
          : undefined;
    const repo = githubRepo(url);
    if (!session || !project || !repo) {
      throw new ServiceError(
        403,
        "sandbox_push_refused",
        "No GitHub token goes to this sandbox: it isn't a session's, or the URL isn't a GitHub repository",
      );
    }
    // Both URLs are the server's own today; compared anyway, so a later caller can't widen the
    // token's reach to another repository (final review, minor 5).
    if (!isProjectRepo(repo, project)) {
      throw new ServiceError(
        403,
        "sandbox_push_refused",
        `No GitHub token goes to this sandbox for ${repo.owner}/${repo.repo}: it isn't the project's GitHub repository`,
      );
    }
    const target = {
      backend,
      name: record.sandboxRef as string,
      base: this.deps.sandboxes.cloud.networkFor(backend, session, project),
    };
    const push = command.name === "harden.git.push" ? command : null;
    const op = push ? "write" : "read";
    // A held session's sandbox gets no token rule, for a push or a clone (F1).
    this.deps.holds?.assertNotHeld(session.id);
    // The refs before a push's window opens, read by the server itself with a deadline, outside
    // the sandbox's lane: a slow GitHub holds nothing else of the sandbox (I-A, F2, minor 2).
    const window: RefWindow | null =
      push && this.deps.refs
        ? await this.deps.refs.before(
            repo,
            { branch: push.branch, ...(push.commit ? { commit: push.commit } : {}) },
            session,
            project,
          )
        : null;
    let result: unknown;
    let failure: { error: unknown } | null = null;
    try {
      result = await this.laid(target, repo, op, credential, push, command, send, session.id);
    } catch (error) {
      failure = { error };
    }
    if (window) {
      // Compared once the rule is off (or the sandbox is being stopped), outside the lane.
      await window.close();
    }
    if (failure) throw failure.error;
    // The push went through but the check held the session: its caller (a pull request, a
    // handoff) goes no further.
    if (window) this.deps.holds?.assertNotHeld(session.id);
    return result;
  }

  /** The rule laid, the command sent, the rule removed and confirmed gone, in the sandbox's lane. */
  private laid(
    target: Parameters<PolicyLanes["exclusive"]>[0],
    repo: { owner: string; repo: string },
    op: "read" | "write",
    credential: GitCredential,
    push: HardenGitPushCommand | null,
    command: RunnerCommand,
    send: (command: RunnerCommand) => Promise<unknown>,
    sessionId: string,
  ): Promise<unknown> {
    const { backend } = target;
    return this.deps.lanes.exclusive(target, async (lane) => {
      // Held while it waited for the lane: nothing is laid.
      this.deps.holds?.assertNotHeld(sessionId);
      const placeholder = newPlaceholder();
      const laid = githubRule(repo, op, credential, placeholder);
      lane.op = laid;
      let laidError: string | null = null;
      try {
        await this.deps.lanes.write(target, lane, { save: false });
      } catch (error) {
        // An update isn't atomic: the rule may be live anyway, so it is removed and checked below.
        laidError = errorMessage(error);
      }
      try {
        if (laidError !== null) {
          throw new ServiceError(
            503,
            "sandbox_policy_failed",
            `The GitHub token couldn't be set at ${backend.driver.label}'s proxy, so nothing was sent: ${laidError}`,
          );
        }
        this.deps.log?.(
          `sandboxes: ${target.name}: ${op === "write" ? "push" : "clone/fetch"} with the token at the proxy`,
        );
        const sent = send({
          ...command,
          credential: { ...credential, password: placeholder },
        } as RunnerCommand);
        if (!push?.timeoutMs) return await sent;
        // The push's hard cap: past it the rule comes off, whatever the runner says (I-A).
        const cap = (this.deps.deadline ?? realDeadline)(push.timeoutMs + PUSH_REPLY_MARGIN_MS);
        sent.catch(() => undefined);
        try {
          return await Promise.race([sent, cap.promise]);
        } finally {
          cap.cancel();
        }
      } finally {
        lane.op = null;
        await this.deps.lanes.writeConfirmed(target, lane, { save: false, removed: [laid] });
      }
    });
  }
}
