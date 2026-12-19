import { randomBytes } from "node:crypto";
import type { CloudNetworkPolicy } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../../services/errors";
import type { CloudExecutionBackend } from "../backend";
import type { CloudProbe, CloudProxyRule } from "../driver";

/**
 * One sandbox's outbound policy, written only by the server (phase C8). Vercel's API replaces the
 * whole policy on each update and reads back "sanitized and incomplete", so the server never
 * reads a policy back to change it: each write is built from its own copy, the base allow-list
 * from the Sandboxes page's settings (`CloudSandboxes.networkFor`), then the rules laid over it,
 * the provider keys of the session (while delivery is "at the proxy") and the rule of the one git
 * operation going now. Writes to one sandbox are serialised, and an operation holds its sandbox's
 * lane for its whole duration, so two operations never overlap and no write drops another's rule.
 *
 * A removed rule is confirmed gone by behaviour: a request from inside the sandbox carrying its
 * placeholder must get the answer the host gives an unknown credential (GitHub's 401). An update
 * isn't atomic with the saved configuration, so a failed one, or one whose probe isn't answered
 * that way, is treated as still live: it is tried again, and when it still can't be confirmed the
 * sandbox is stopped (a stop ends its run, and the next run starts from the saved policy, which
 * never holds an operation's rule) and the failure is reported.
 */

/** A rule laid over a sandbox's policy, with the request that shows whether it is still live. */
export interface LaidRule {
  rule: CloudProxyRule;
  check: CloudProbe & { absentStatus: number };
}

/** The sandbox a write is for, and its allow-list now (from the server's own settings). */
export interface LaneTarget {
  backend: CloudExecutionBackend;
  name: string;
  base: CloudNetworkPolicy;
}

/** What the server last laid over one sandbox's allow-list. */
export interface Lane {
  keys: LaidRule[];
  op: LaidRule | null;
  /** The allow-list last written; null until the first write since the server started. */
  base: CloudNetworkPolicy | null;
  tail: Promise<unknown>;
  /**
   * Why the lane is closed: a rule couldn't be confirmed removed and the sandbox must stop
   * (final review, I-B and minor 1). A closed lane is kept, never replaced, so work queued on it
   * and work that comes later are refused alike; it opens again only once the stop is confirmed
   * (`reopen`). Null while open.
   */
  closed: string | null;
  /** When the provider-key rules now in `keys` were laid (ms); undefined before any. */
  keysLaidAt?: number;
}

export interface LaneDeps {
  /**
   * The sandbox must stop: a removed rule may still be live. Called synchronously before the
   * caller fails; it books the sandbox as one that must stop (durably) and starts the stop,
   * whose retries the lifecycle's tick owns. Not awaited; a rejection is only logged.
   */
  failClosed(target: LaneTarget, reason: string): void | Promise<void>;
  /** Why work on this sandbox is refused now (it must stop), or null. */
  refusal?(target: Pick<LaneTarget, "backend" | "name">): string | null;
  /** Waits between attempts; tests give one that doesn't. */
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

/** How many times a write and its check are tried before the sandbox is stopped. */
export const LANE_ATTEMPTS = 3;

/** Tests: how lanes made from now wait between attempts (null: real timers). */
export const laneTiming: { sleep: ((ms: number) => Promise<void>) | null } = { sleep: null };

/** A placeholder the sandbox may hold: random, worthless outside its one rule. */
export function newPlaceholder(): string {
  return `ch-ph-${randomBytes(24).toString("hex")}`;
}

/** Whether a backend can lay header rules over a sandbox's policy and check them. */
export function canInject(backend: CloudExecutionBackend): boolean {
  const { driver } = backend;
  return driver.capabilities().credentialInjection && !!driver.setPolicy && !!driver.probe;
}

/** Whether a backend can change a sandbox's policy at all (live host edits). */
export function canSetPolicy(backend: CloudExecutionBackend): boolean {
  return (
    backend.driver.capabilities().networkPolicy === "allow-list-live" && !!backend.driver.setPolicy
  );
}

export class PolicyLanes {
  private readonly lanes = new Map<string, Lane>();

  constructor(private readonly deps: LaneDeps) {}

  private key(target: Pick<LaneTarget, "backend" | "name">): string {
    return `${target.backend.id}:${target.name}`;
  }

  private lane(target: Pick<LaneTarget, "backend" | "name">): Lane {
    const key = this.key(target);
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { keys: [], op: null, base: null, tail: Promise.resolve(), closed: null };
      this.lanes.set(key, lane);
    }
    return lane;
  }

  /** Why work on the sandbox's lane is refused now, or null. */
  closedReason(target: Pick<LaneTarget, "backend" | "name">): string | null {
    return this.lanes.get(this.key(target))?.closed ?? this.deps.refusal?.(target) ?? null;
  }

  /** Whether an operation's rule is laid over the sandbox now (tests, the page). */
  busy(target: Pick<LaneTarget, "backend" | "name">): boolean {
    return this.lanes.get(this.key(target))?.op != null;
  }

  /** The provider-key rules laid over a sandbox now (names only are ever shown). */
  keysOf(target: Pick<LaneTarget, "backend" | "name">): readonly LaidRule[] {
    return this.lanes.get(this.key(target))?.keys ?? [];
  }

  /** When the provider-key rules laid over a sandbox now were laid (ms); null with none. */
  keysLaidAt(target: Pick<LaneTarget, "backend" | "name">): number | null {
    const lane = this.lanes.get(this.key(target));
    return lane && lane.keys.length > 0 ? (lane.keysLaidAt ?? null) : null;
  }

  /** The allow-list last written to a sandbox since the server started; null when unknown. */
  lastBase(target: Pick<LaneTarget, "backend" | "name">): CloudNetworkPolicy | null {
    return this.lanes.get(this.key(target))?.base ?? null;
  }

  /**
   * The sandbox's stop is confirmed (or it is gone): its run, and any rule in it, ended. The
   * lane's memory goes (the next link rewrites the whole policy from the server's copy) and it is
   * open again. Work refused while it was closed isn't run later.
   */
  reopen(target: Pick<LaneTarget, "backend" | "name">): void {
    const lane = this.lanes.get(this.key(target));
    if (!lane) return;
    lane.closed = null;
    lane.keys = [];
    lane.op = null;
    lane.base = null;
  }

  /**
   * Run `fn` alone on the sandbox's lane: nothing else writes its policy meanwhile. There is
   * one lane per sandbox for the server's whole run, so two writers never overlap, even around a
   * fail-closed stop (final review, minor 1): work on a closed lane, queued before it closed or
   * asked for after, is refused with 503 and never runs.
   */
  exclusive<T>(target: LaneTarget, fn: (lane: Lane) => Promise<T>): Promise<T> {
    const lane = this.lane(target);
    const step = () => {
      const closed = lane.closed ?? this.deps.refusal?.(target) ?? null;
      if (closed) {
        return Promise.reject(new ServiceError(503, "sandbox_must_stop", closed));
      }
      return fn(lane);
    };
    const run = lane.tail.then(step, step);
    lane.tail = run.catch(() => undefined);
    return run;
  }

  private rules(lane: Lane): CloudProxyRule[] {
    return [...lane.keys, ...(lane.op ? [lane.op] : [])].map((laid) => laid.rule);
  }

  private sleep(ms: number): Promise<void> {
    const sleep =
      this.deps.sleep ?? laneTiming.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t)));
    return sleep(ms);
  }

  /**
   * Write the lane's whole policy once (inside `exclusive`). `save` also saves it as the
   * sandbox's configuration; an operation's rule is never saved, so while one is laid only the
   * running session is written.
   */
  async write(target: LaneTarget, lane: Lane, opts: { save: boolean }): Promise<void> {
    const setPolicy = target.backend.driver.setPolicy;
    if (!setPolicy) {
      throw new ServiceError(
        400,
        "policy_unsupported",
        "This backend can't change a sandbox's policy",
      );
    }
    const save = opts.save && lane.op === null;
    await setPolicy.call(
      target.backend.driver,
      target.name,
      { network: target.base, rules: this.rules(lane) },
      { save },
    );
    lane.base = target.base;
  }

  /**
   * Write the lane's policy and confirm every rule in `removed` is gone by behaviour, trying
   * again up to `LANE_ATTEMPTS` times; when it can't be confirmed the sandbox is stopped and a
   * 503 is thrown. A sandbox that isn't running has no live rule to check: its saved policy is
   * what its next run starts with.
   */
  async writeConfirmed(
    target: LaneTarget,
    lane: Lane,
    opts: {
      save: boolean;
      removed: readonly LaidRule[];
      /** Stop the sandbox when it fails (default: when a rule came off). */
      stopOnFailure?: boolean;
    },
  ): Promise<void> {
    let why = "";
    for (let attempt = 1; attempt <= LANE_ATTEMPTS; attempt++) {
      try {
        // A session-only write reaches the running session alone: on a sandbox that stopped by
        // itself meanwhile there is no session, and no live rule, to write or check (final
        // review, minor 2). Its saved policy never held the operation's rule.
        if (!opts.save && !(await this.running(target))) return;
        await this.write(target, lane, opts);
        if (opts.removed.length === 0 || !(await this.running(target))) return;
        const gone = await this.confirm(target, opts.removed);
        if (gone) return;
        why = "a request with its placeholder was still answered as if the rule swapped it";
      } catch (error) {
        why = errorMessage(error);
      }
      this.deps.log?.(
        `sandboxes: ${target.name}: policy write ${attempt}/${LANE_ATTEMPTS} not confirmed: ${why}`,
      );
      if (attempt < LANE_ATTEMPTS) await this.sleep(1000 * attempt);
    }
    if (!(opts.stopOnFailure ?? opts.removed.length > 0)) {
      throw new ServiceError(
        503,
        "sandbox_policy_failed",
        `${target.name}'s network policy at ${target.backend.driver.label} couldn't be changed: ${why}`,
      );
    }
    const reason =
      opts.removed.length > 0
        ? `A credential rule at ${target.backend.driver.label}'s proxy couldn't be confirmed removed from ${target.name} (${why}): the sandbox is stopped so no rule can outlive its run`
        : `${target.name}'s network policy at ${target.backend.driver.label} couldn't be confirmed (${why}): the sandbox is stopped so it can't keep a policy wider than the one set`;
    // The lane stays, closed: queued work and later callers are refused until the stop is
    // confirmed; the rule counts as live until then (final review, I-B and minor 1).
    lane.closed = reason;
    const failed = (error: unknown) =>
      this.deps.log?.(`sandboxes: ${target.name}: stopping it failed: ${errorMessage(error)}`);
    try {
      // The server's `failClosed` books the sandbox and starts its stop without waiting for it
      // (a failed write can come from a link's own handshake, which the stop's dropping of that
      // link would wait on), so this returns at once; the tick retries a stop that fails.
      await Promise.resolve(this.deps.failClosed(target, reason)).catch(failed);
    } catch (error) {
      failed(error);
    }
    throw new ServiceError(503, "sandbox_policy_unconfirmed", reason);
  }

  private async running(target: LaneTarget): Promise<boolean> {
    const summary = await target.backend.driver.get(target.name);
    return summary?.state === "running";
  }

  /** Each removed rule's request answered as the host answers an unknown credential. */
  private async confirm(target: LaneTarget, removed: readonly LaidRule[]): Promise<boolean> {
    const probe = target.backend.driver.probe;
    if (!probe) return false;
    for (const laid of removed) {
      const status = await probe.call(target.backend.driver, target.name, {
        url: laid.check.url,
        headers: laid.check.headers,
      });
      if (status !== laid.check.absentStatus) return false;
    }
    return true;
  }
}
