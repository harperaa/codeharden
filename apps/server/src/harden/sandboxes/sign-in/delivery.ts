import {
  isCloudBackendId,
  type Project,
  type RunnerRecord,
  type SandboxInstallScripts,
  type Session,
} from "@codeden/contracts";
import type { RunnerClient } from "../../../runner/client";
import { errorMessage } from "../../../services/errors";
import type { ProxyKeys } from "../injection/keys";
import { canInject, canSetPolicy } from "../injection/lanes";
import { networkNotice } from "../network";
import type { HardenSandboxService } from "../wrapper";

/**
 * Package install scripts in a session's sandbox (§9.6): the project's switch when it set one,
 * else on for a session a person started and off for any other (factory, automation, a PM's or
 * the orchestrator's), since nobody watches those.
 */
export function installScriptsAllowed(
  session: Pick<Session, "startedBy">,
  projectSwitch: SandboxInstallScripts | null,
): boolean {
  if (projectSwitch) return projectSwitch === "on";
  return session.startedBy?.kind === "user";
}

export interface DeliveryDeps {
  sandboxes: HardenSandboxService;
  session(id: string): Session | undefined;
  project(id: string): Project | undefined;
  /** Keys at the provider's proxy and the policy written on each link (C8). */
  keys?: ProxyKeys;
  log?: (message: string) => void;
}

/** A runner the server may send credentials to: a session's sandbox of this install. */
interface Target {
  session: Session;
  project: Project;
}

/**
 * Sends a sandbox's runner what its session needs before anything starts on a new link
 * (`docs/codeharden-cloud-sandboxes.md` §9.2, §9.6, phase C6), from the `handshake` hook every
 * link passes: a first start, a restart's reattach, a wake, a forced resume, a rollover and the
 * clone check all make a new link, and so does the client's own reconnect. It sends:
 * - `harden.credentials`: the session's own provider's credential only (none for a provider
 *   that needs none, and none once a person removed it), replacing whatever the runner held;
 * - `harden.installScripts`: whether package install scripts may run there.
 *
 * Only a runner whose server record is a sandbox of this install, made for a session, gets
 * either: never the home runner (no hooks), never a record that isn't a sandbox (no sandbox
 * name, no session, a backend this server doesn't drive), and never one its backend doesn't list
 * as this install's. Nothing the runner says decides it, and no runner can ask for credentials:
 * the protocol has no such message.
 */
export class CredentialDelivery {
  /** The last delivery to each runner record, which a new link waits for. */
  private readonly last = new Map<string, Promise<void>>();
  /** How many deliveries each record got (names only), for the page and tests. */
  readonly sent = new Map<string, number>();

  constructor(private readonly deps: DeliveryDeps) {}

  /** The handshake hook: deliver, and remember it for `settled`. */
  handshake(record: RunnerRecord, client: Pick<RunnerClient, "request">): Promise<void> {
    const delivery = this.deliver(record, client).then(() => undefined);
    this.last.set(record.id, delivery);
    return delivery;
  }

  /** Resolves once the latest delivery to the record is done (never rejects). */
  settled(recordId: string): Promise<void> {
    return this.last.get(recordId) ?? Promise.resolve();
  }

  /** The session and project a record's runner may get credentials for, or null. */
  async target(record: RunnerRecord): Promise<Target | null> {
    const { sandboxes } = this.deps;
    if (record.home || !record.sandboxRef || !record.sessionId) return null;
    const backend =
      record.backend === "docker"
        ? sandboxes.docker
        : isCloudBackendId(record.backend)
          ? await sandboxes.cloud.backend(record.backend)
          : undefined;
    if (!backend) return null;
    const stored = sandboxes.records().find((r) => r.id === record.id);
    if (
      !stored ||
      stored.home ||
      stored.state === "deleted" ||
      stored.backend !== record.backend ||
      stored.sandboxRef !== record.sandboxRef ||
      stored.sessionId !== record.sessionId
    ) {
      return null;
    }
    const own = await backend.list().catch(() => []);
    const listed = own.find((s) => s.container === record.sandboxRef);
    if (!listed || listed.sessionId !== record.sessionId) return null;
    const session = this.deps.session(record.sessionId);
    if (session?.role !== "agent" || !session.projectId) return null;
    const project = this.deps.project(session.projectId);
    return project ? { session, project } : null;
  }

  /** The restricted-network notice for the session's sandbox; none on Docker or when open. */
  private async networkNotice(record: RunnerRecord, session: Session, project: Project) {
    if (!isCloudBackendId(record.backend)) return null;
    const backend = await this.deps.sandboxes.cloud.backend(record.backend);
    if (!backend) return null;
    const policy = this.deps.sandboxes.cloud.networkFor(backend, session, project);
    return networkNotice(backend.driver.capabilities(), policy);
  }

  /**
   * The provider's variables for this link. On a backend that can set a sandbox's policy (C8),
   * the policy is written first from the server's own copy, with the key's rules when it is
   * injected (then the runner gets placeholders); a write that can't be confirmed throws, the
   * sandbox is stopped, and nothing is sent.
   */
  private async policyFor(record: RunnerRecord, session: Session, project: Project) {
    const { sandboxes } = this.deps;
    const env = await sandboxes.signIn.envFor(session.provider);
    const keys = this.deps.keys;
    const backend = isCloudBackendId(record.backend)
      ? await sandboxes.cloud.backend(record.backend)
      : undefined;
    if (!keys || !backend || !record.sandboxRef || !(canSetPolicy(backend) || canInject(backend))) {
      return env;
    }
    const base = sandboxes.cloud.networkFor(backend, session, project);
    return keys.prepare({ backend, name: record.sandboxRef, base }, session.provider, env);
  }

  /** Deliver again to a linked runner (a delivery switch, C8); whether it was sent. */
  async redeliver(record: RunnerRecord, client: Pick<RunnerClient, "request">): Promise<boolean> {
    const delivery = this.deliver(record, client);
    this.last.set(
      record.id,
      delivery.then(() => undefined),
    );
    return delivery;
  }

  private async deliver(
    record: RunnerRecord,
    client: Pick<RunnerClient, "request">,
  ): Promise<boolean> {
    const { sandboxes, log } = this.deps;
    try {
      const target = await this.target(record);
      if (!target) return false;
      const { session, project } = target;
      const env = await this.policyFor(record, session, project);
      const providers = env ? { [session.provider]: env } : {};
      await client.request({ name: "harden.credentials", providers }, 30_000);
      const allow = installScriptsAllowed(
        session,
        sandboxes.config.store.project(project.id).installScripts,
      );
      await client.request({ name: "harden.installScripts", allow }, 30_000);
      const notice = await this.networkNotice(record, session, project);
      await client.request({ name: "harden.network", notice }, 30_000);
      this.sent.set(record.id, (this.sent.get(record.id) ?? 0) + 1);
      log?.(
        `sandboxes: [${record.id}] sent ${env ? `${session.provider}'s sign-in` : "no sign-in"}, install scripts ${allow ? "on" : "off"}, network ${notice ? "restricted" : "open"}`,
      );
      return true;
    } catch (error) {
      log?.(`sandboxes: [${record.id}] sign-in not sent: ${errorMessage(error)}`);
      return false;
    }
  }
}
