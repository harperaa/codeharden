import { isCloudBackendId, type RunnerRecord, type Session } from "@codeden/contracts";
import type { Db } from "../../db/client";
import { findRunnerRecord } from "../../events/runner-projection";
import type { SandboxHub } from "../../execution/sandboxes";

/**
 * What upstream's `SandboxService` is allowed to see of the fork's cloud sandboxes: nothing it
 * would act on. Upstream drives Docker (and, from upstream 0.8, its own Box backend); every other
 * runner record it treats as Docker's (its `reattach` and `power` pick Box for `upstash-box` and
 * Docker for anything else). A Vercel or Cloudflare sandbox is the fork's to link, wake and stop
 * (`CloudSandboxes`), so the two helpers below keep upstream's hands off it.
 *
 * Both work with upstream's service before and after it gained `power()` and moved its reattach
 * into `SandboxLinks`, so the fork's wrapper compiles and behaves the same on either.
 */

/** A runner's client as upstream's service reads it (only its connection state). */
type ClientLike = NonNullable<ReturnType<SandboxHub["client"]>>;

/**
 * Stands for a cloud sandbox's runner that the fork has not linked (yet, or on purpose: stopped,
 * held by a gate). Upstream's reattach skips every record whose `client(id)` it finds, so it never
 * looks the sandbox up in Docker, never marks its runner deleted and never adds a Docker link for
 * it. Only its connection state is ever read.
 */
const LINKED_BY_THE_FORK = { status: { state: "disconnected" } } as unknown as ClientLike;

/**
 * The runner hub as upstream's service gets it: the real hub, except that a cloud sandbox's runner
 * always counts as known (`client`), and upstream can't add one (`add` refuses: the fork's
 * `CloudSandboxes` makes its links).
 */
export function upstreamHubView(hub: SandboxHub, db: Db): SandboxHub {
  const cloud = (id: string) => {
    const record = findRunnerRecord(db, id);
    return !!record && isCloudBackendId(record.backend);
  };
  return {
    add: (spec) => {
      if (isCloudBackendId(spec.backend)) {
        throw new Error(`A ${spec.backend} sandbox is linked by CodeHarden's cloud sandboxes`);
      }
      return hub.add(spec);
    },
    remove: (id, opts) => hub.remove(id, opts),
    client: (id) => hub.client(id) ?? (cloud(id) ? LINKED_BY_THE_FORK : undefined),
    forRunnerId: (runnerId) => hub.forRunnerId(runnerId),
  };
}

type Power = (session: Session, wake: boolean) => Promise<void>;

/**
 * Send upstream's `power(session, wake)` (pause and wake a session's sandbox, from upstream 0.8)
 * for a cloud sandbox to `cloud` instead; Docker's and Box's stay upstream's. Before upstream had
 * `power()` there is nothing to route and this does nothing. It is set on the instance (not as an
 * `override`) because the method doesn't exist on every upstream version the wrapper builds with.
 */
export function routeCloudPower(
  service: object,
  recordFor: (session: Session) => RunnerRecord | undefined,
  cloud: (session: Session, record: RunnerRecord, wake: boolean) => Promise<void>,
): void {
  const upstream = (service as { power?: unknown }).power;
  if (typeof upstream !== "function") return;
  const own = upstream as Power;
  const routed: Power = (session, wake) => {
    const record = recordFor(session);
    if (record && isCloudBackendId(record.backend)) return cloud(session, record, wake);
    return own.call(service, session, wake);
  };
  Object.defineProperty(service, "power", {
    configurable: true,
    writable: true,
    value: routed,
  });
}
