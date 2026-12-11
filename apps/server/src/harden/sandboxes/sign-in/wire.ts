import { join } from "node:path";
import { hardenSandboxRefFor, type Project } from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { errorMessage } from "../../../services/errors";
import { GitTokenBroker } from "../injection/github";
import { ProxyKeys } from "../injection/keys";
import { PolicyLanes } from "../injection/lanes";
import { octokitRefsApi, RefNotices, RefWatch } from "../injection/ref-watch";
import type { SandboxLifecycle } from "../lifecycle";
import { MustStopBook } from "../must-stop";
import { type OctokitLike, octokitProtectionApi, RepoProtectionReader } from "../protection";
import { guardSandboxPush } from "../push-guard";
import { registerSandboxRunnerHandlers } from "../runner-hooks";
import { containHeldSession } from "../security-contain";
import { SecurityHolds } from "../security-holds";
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
  // Sandboxes that must stop, kept until their stop is confirmed (final review, I-B).
  const mustStop = new MustStopBook(
    join(sandboxes.home, "harden-sandboxes", "must-stop.json"),
    () => Date.now(),
    log,
  );
  const lanes = new PolicyLanes({
    // Fail closed: a rule that may still be live ends with the run it was laid on. The sandbox
    // is booked as one that must stop before the stop is tried, so a stop that fails (the
    // provider's API down, the usual reason a removal can't be confirmed) is tried again by the
    // lifecycle's tick, and nothing reaches the sandbox meanwhile.
    failClosed: (target, reason) => {
      mustStop.add(target.backend.id, target.name, reason);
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
      void stop
        .then(() => mustStop.tried(target.backend.id, target.name, null))
        .catch((error: unknown) => {
          mustStop.tried(target.backend.id, target.name, errorMessage(error));
          log?.(`sandboxes: ${target.name}: stopping it failed: ${errorMessage(error)}`);
        });
    },
    refusal: (target) => mustStop.refusal(target.backend.id, target.name),
    log,
  });
  // No link, resume or wake reaches a sandbox that must stop, on any backend.
  void sandboxes.cloud
    .all()
    .then((all) => {
      for (const backend of all) {
        backend.guards.linkRefusal.push((name) => mustStop.refusal(backend.id, name));
        // The server's own records name sandboxes it made, whatever its book says (minor 7).
        backend.recordedNames = () =>
          sandboxes
            .records()
            .filter((r) => r.backend === backend.id && r.sandboxRef && r.state !== "deleted")
            .map((r) => r.sandboxRef as string);
      }
    })
    .catch(() => undefined);
  const keys = new ProxyKeys({ signIn: sandboxes.signIn, lanes });
  // Sessions held by a security notice (F1): held on the server until a person lifts it here.
  const holds = new SecurityHolds({
    file: join(sandboxes.home, "harden-sandboxes", "security-holds.json"),
    inSandbox: (id) =>
      sandboxes
        .records()
        .some((r) => r.sessionId === id && !!r.sandboxRef && r.state !== "deleted"),
    contain: (id) =>
      containHeldSession(
        {
          sandboxes,
          services,
          stopSandbox: async (sid) => (await opts.lifecycle?.stopHeld(sid)) ?? false,
          log,
        },
        id,
      ),
    now: () => Date.now(),
    log,
  });
  sandboxes.holds = holds;
  // Refs around each push window, read with the server's own GitHub access (I-A, F2).
  const refNotices = new RefNotices({
    inbox: services.inbox,
    holds,
    note: (sessionId, message) => opts.lifecycle?.securityNote(sessionId, message),
    now: () => Date.now(),
    log,
  });
  const refs = new RefWatch({
    api: () => octokitRefsApi(run as unknown as Parameters<typeof octokitRefsApi>[0]),
    notices: refNotices,
    session,
    project,
    now: () => Date.now(),
    file: join(sandboxes.home, "harden-sandboxes", "ref-watch.json"),
    log,
  });
  // Its record failing to read holds every sandbox session, repaired with the holds (N1).
  holds.refWatch = refs;
  const broker = new GitTokenBroker({ sandboxes, lanes, session, project, refs, holds, log });
  sandboxes.injection = { lanes, keys, mustStop, refs };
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
