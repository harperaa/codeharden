import { hardenSandboxRefFor, type Project } from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { errorMessage } from "../../../services/errors";
import { GitTokenBroker } from "../injection/github";
import { ProxyKeys } from "../injection/keys";
import { PolicyLanes } from "../injection/lanes";
import type { SandboxLifecycle } from "../lifecycle";
import { type OctokitLike, octokitProtectionApi, RepoProtectionReader } from "../protection";
import { guardSandboxPush } from "../push-guard";
import { registerSandboxRunnerHandlers } from "../runner-hooks";
import type { HardenSandboxService } from "../wrapper";
import { CredentialDelivery } from "./delivery";

/**
 * Connect the fork's C6 and C8 pieces to a running server (from `startHardenSandboxLifecycle`,
 * before any sandbox is linked again): the sign-in delivery and the push rule on every sandbox
 * runner's link (`runner-hooks.ts`), the default branch's protection reader, and (C8) the
 * sandboxes' policy lanes, with the GitHub token and the provider keys at the proxy.
 */
export function wireSandboxSignIn(opts: {
  sandboxes: HardenSandboxService;
  services: AppServices;
  /** Where the server clones a project from (a test's git broker); the GitHub URL otherwise. */
  cloneUrl?: (project: Project) => Promise<string | null>;
  /** The lifecycle, whose stop a rule that can't be confirmed removed goes through. */
  lifecycle?: SandboxLifecycle;
  log?: (message: string) => void;
}): void {
  const { sandboxes, services, log } = opts;
  const session = (id: string) => services.sessionRepo.find(id)?.session;
  const project = (id: string) => {
    try {
      return services.projects.get(id);
    } catch {
      return undefined;
    }
  };
  const run = services.github.client.run.bind(services.github.client) as <T>(
    fn: (octokit: OctokitLike) => Promise<T>,
  ) => Promise<T>;
  const protection = new RepoProtectionReader({
    api: () => octokitProtectionApi(run),
    now: () => Date.now(),
    log,
  });
  sandboxes.protection = protection;
  const lanes = new PolicyLanes({
    // Fail closed: a rule that may still be live ends with the run it was laid on.
    failClosed: async (target, reason) => {
      const record = sandboxes
        .records()
        .find(
          (r) =>
            r.backend === target.backend.id &&
            r.sandboxRef === target.name &&
            r.state !== "deleted",
        );
      const owner = record?.sessionId ? session(record.sessionId) : undefined;
      log?.(`sandboxes: ${target.name}: ${reason}`);
      // Started, not awaited: a failed write can come from the link's own handshake, and the
      // stop drops that link, which waits for its handshake. The caller fails at once.
      const stop = opts.lifecycle
        ? opts.lifecycle.stop(target.backend, target.name, record, owner, "policy_stop", reason)
        : target.backend.stop(hardenSandboxRefFor(target.backend.id, target.name));
      void stop.catch((error: unknown) =>
        log?.(`sandboxes: ${target.name}: stopping it failed: ${errorMessage(error)}`),
      );
    },
    log,
  });
  const keys = new ProxyKeys({ signIn: sandboxes.signIn, lanes });
  const broker = new GitTokenBroker({ sandboxes, lanes, session, project, log });
  sandboxes.injection = { lanes, keys };
  const delivery = new CredentialDelivery({ sandboxes, session, project, keys, log });
  sandboxes.delivery = delivery;
  sandboxes.cloud.delivered = (recordId) => delivery.settled(recordId);
  registerSandboxRunnerHandlers(sandboxes.hub, {
    handshake: (record, client) => delivery.handshake(record, client),
    push: (record, command, client) =>
      guardSandboxPush(
        {
          session,
          project,
          cloneUrl: opts.cloneUrl,
          githubDefault: (id) => protection.githubDefault(id),
          log,
        },
        record,
        command,
        client,
      ),
    brokered: (record, command, send) => broker.carry(record, command, send),
  });
}
