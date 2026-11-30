import type { CloudNetworkPolicy, HardenPolicyApplied, Project, Session } from "@codeden/contracts";
import { errorMessage } from "../../../services/errors";
import type { CloudExecutionBackend } from "../backend";
import type { HardenSandboxService } from "../wrapper";
import { canInject, canSetPolicy, type LaneTarget } from "./lanes";

/**
 * A changed policy applied to the sandboxes it is for (phase C8, capability `allow-list-live`):
 * an edited extra-hosts list or "Open internet" on the Sandboxes page reaches every sandbox of
 * that backend (or project) now, a running one's session and its saved configuration, a stopped
 * one's saved configuration (it isn't woken); and a provider's key delivery switched (or its key
 * removed) is laid or taken off its sessions' sandboxes. A change that makes a sandbox stricter
 * and can't be applied stops it, so it never keeps a wider policy than the one set.
 */

export interface ApplyDeps {
  sandboxes: HardenSandboxService;
  session(id: string): Session | undefined;
  project(id: string): Project | undefined;
}

/** Whether `next` allows less than `previous` (unknown counts as stricter: fail closed). */
export function stricter(previous: CloudNetworkPolicy | null, next: CloudNetworkPolicy): boolean {
  if (!previous) return true;
  if (next.mode === "open") return false;
  if (previous.mode === "open") return true;
  return previous.hosts.some((host) => !next.hosts.includes(host));
}

interface Own {
  backend: CloudExecutionBackend;
  name: string;
  running: boolean;
  session: Session;
  project: Project;
}

/** This install's sandboxes of sessions, on backends that can change a policy. */
async function ownSandboxes(deps: ApplyDeps, keep: (own: Own) => boolean): Promise<Own[]> {
  const out: Own[] = [];
  for (const backend of await deps.sandboxes.cloud.all()) {
    if (!canSetPolicy(backend) && !canInject(backend)) continue;
    const listed = await backend.listOwn().catch(() => []);
    for (const s of listed) {
      if (!s.sessionId || s.state === "gone" || s.state === "failed") continue;
      const session = deps.session(s.sessionId);
      const project = session?.projectId ? deps.project(session.projectId) : undefined;
      if (!session || !project) continue;
      const own = { backend, name: s.name, running: s.state === "running", session, project };
      if (keep(own)) out.push(own);
    }
  }
  return out;
}

const empty = (): HardenPolicyApplied => ({ running: 0, stopped: 0, failed: [] });

/** Apply the network the page's settings give now to the sandboxes of `backends` or `projects`. */
export async function applyNetworkChange(
  deps: ApplyDeps,
  changed: { backends: ReadonlySet<string>; projects: ReadonlySet<string> },
): Promise<HardenPolicyApplied> {
  const result = empty();
  const lanes = deps.sandboxes.injection?.lanes;
  if (!lanes) return result;
  const own = await ownSandboxes(
    deps,
    (o) => changed.backends.has(o.backend.id) || changed.projects.has(o.project.id),
  );
  for (const o of own) {
    const target: LaneTarget = {
      backend: o.backend,
      name: o.name,
      base: deps.sandboxes.cloud.networkFor(o.backend, o.session, o.project),
    };
    const stopOnFailure = o.running && stricter(lanes.lastBase(target), target.base);
    try {
      await lanes.exclusive(target, (lane) =>
        lanes.writeConfirmed(target, lane, { save: true, removed: [], stopOnFailure }),
      );
      if (o.running) result.running += 1;
      else result.stopped += 1;
    } catch (error) {
      result.failed.push({
        name: o.name,
        reason: errorMessage(error).slice(0, 500),
        stopped: stopOnFailure,
      });
    }
  }
  return result;
}

/**
 * A provider's key delivery changed, or its key did: every sandbox of its sessions gets it now.
 * A linked one gets the whole delivery again (its policy written, then its runner sent the key or
 * a placeholder); a stopped one's saved policy loses any key rule (its next link lays what it
 * needs then).
 */
export async function applyKeyDelivery(
  deps: ApplyDeps,
  provider: string,
): Promise<HardenPolicyApplied> {
  const result = empty();
  const { sandboxes } = deps;
  const keys = sandboxes.injection?.keys;
  if (!keys) return result;
  const own = await ownSandboxes(deps, (o) => o.session.provider === provider);
  for (const o of own) {
    const target: LaneTarget = {
      backend: o.backend,
      name: o.name,
      base: sandboxes.cloud.networkFor(o.backend, o.session, o.project),
    };
    const record = sandboxes
      .records()
      .find((r) => r.backend === o.backend.id && r.sandboxRef === o.name && r.state !== "deleted");
    const client = record ? sandboxes.hub.client(record.id) : undefined;
    try {
      if (o.running && record && client?.status.state === "connected" && sandboxes.delivery) {
        const sent = await sandboxes.delivery.redeliver(record, client);
        if (!sent) throw new Error("its sign-in couldn't be sent again (see the server's log)");
        result.running += 1;
      } else {
        await keys.drop(target);
        result.stopped += 1;
      }
    } catch (error) {
      result.failed.push({
        name: o.name,
        reason: errorMessage(error).slice(0, 500),
        stopped: false,
      });
    }
  }
  return result;
}
