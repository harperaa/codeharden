import type { Project } from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { type OctokitLike, octokitProtectionApi, RepoProtectionReader } from "../protection";
import { guardSandboxPush } from "../push-guard";
import { registerSandboxRunnerHandlers } from "../runner-hooks";
import type { HardenSandboxService } from "../wrapper";
import { CredentialDelivery } from "./delivery";

/**
 * Connect the fork's C6 pieces to a running server (from `startHardenSandboxLifecycle`, before
 * any sandbox is linked again): the sign-in delivery and the push rule on every sandbox
 * runner's link (`runner-hooks.ts`), and the default branch's protection reader.
 */
export function wireSandboxSignIn(opts: {
  sandboxes: HardenSandboxService;
  services: AppServices;
  /** Where the server clones a project from (a test's git broker); the GitHub URL otherwise. */
  cloneUrl?: (project: Project) => Promise<string | null>;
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
  const delivery = new CredentialDelivery({ sandboxes, session, project, log });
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
  });
}
