import { BackendError } from "../../execution/backend";
import type { CloudSandboxDriver } from "./driver";

/**
 * A deadline on every call the generic layer makes to a cloud driver (review fixes 2, F4). A
 * provider request that never answers (a half-open connection) would otherwise hold whatever
 * awaits it for good: the lifecycle's tick, a stop, and a message waiting on that stop. With
 * this, the call fails with a reason after its deadline, and its caller goes on (the tick with
 * the next sandbox and the next backend, a wake with an answer). The provider's own request may
 * still be going; whatever it does later is seen at the next tick.
 *
 * `CloudExecutionBackend` wraps its driver in this, so everything generic (the lifecycle, the
 * sweep, the Sandboxes page, booking) reaches a driver only through it.
 */

const SECOND = 1000;

/** The most each call may take. Making a sandbox or its image is slower than reading one. */
export const DRIVER_DEADLINES_MS = {
  test: 30 * SECOND,
  get: 30 * SECOND,
  list: 30 * SECOND,
  runs: 30 * SECOND,
  extend: 30 * SECOND,
  stop: 60 * SECOND,
  remove: 60 * SECOND,
  resume: 120 * SECOND,
  start: 120 * SECOND,
  create: 120 * SECOND,
  prepare: 30 * 60 * SECOND,
  /** A policy update applies "without restarting" (C8). */
  setPolicy: 60 * SECOND,
  /** A command in the sandbox that makes one request, with its own 20 s limit. */
  probe: 60 * SECOND,
  /** One listing per sandbox and runner image (the hourly storage booking). */
  storage: 5 * 60 * SECOND,
  /** A public port (C9): one configuration update, and a read to confirm a close. */
  openPort: 60 * SECOND,
  closePort: 60 * SECOND,
} as const;

export type DriverCall = keyof typeof DRIVER_DEADLINES_MS;

/** How a deadline waits: real timers by default, a test's own clock in tests. */
export interface DeadlineTimer {
  set(fire: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const REAL_TIMER: DeadlineTimer = {
  set: (fire, ms) => setTimeout(fire, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

let processTimer: DeadlineTimer = REAL_TIMER;

/**
 * The timer of backends made without one: real timers, unless a test swapped in its own clock
 * (`useHardenDeadlineTimer`). Read at each call, so a swap applies to backends made before it.
 */
export function hardenDeadlineTimer(): DeadlineTimer {
  return {
    set: (fire, ms) => {
      const timer = processTimer;
      return { timer, handle: timer.set(fire, ms) };
    },
    clear: (held) => {
      const { timer, handle } = held as { timer: DeadlineTimer; handle: unknown };
      timer.clear(handle);
    },
  };
}

/** Tests: the clock every backend's deadlines wait on from now; null for real timers again. */
export function useHardenDeadlineTimer(timer: DeadlineTimer | null): void {
  processTimer = timer ?? REAL_TIMER;
}

/** `work`, or a `BackendError` naming the call once its deadline passed. */
export function withDeadline<T>(
  label: string,
  call: DriverCall,
  work: Promise<T>,
  timer: DeadlineTimer,
  deadlines: Readonly<Record<DriverCall, number>> = DRIVER_DEADLINES_MS,
): Promise<T> {
  const ms = deadlines[call];
  return new Promise<T>((resolve, reject) => {
    const handle = timer.set(() => {
      reject(
        new BackendError(
          `${label} didn't answer ${call} within ${Math.round(ms / SECOND)} s; it is tried again later`,
        ),
      );
    }, ms);
    work.then(
      (value) => {
        timer.clear(handle);
        resolve(value);
      },
      (error: unknown) => {
        timer.clear(handle);
        reject(error);
      },
    );
  });
}

/** `driver` with every provider call bounded by its deadline; everything else passes through. */
export function deadlineDriver(
  driver: CloudSandboxDriver,
  timer: DeadlineTimer = REAL_TIMER,
  deadlines: Readonly<Record<DriverCall, number>> = DRIVER_DEADLINES_MS,
): CloudSandboxDriver {
  const bound = <T>(call: DriverCall, work: () => Promise<T>) =>
    withDeadline(driver.label, call, Promise.resolve().then(work), timer, deadlines);
  const { extend, runs, logs, hourlyEstimateUsd, setPolicy, probe, runnerLog, nameFor } = driver;
  const { transferGbUsd, storage, openPort, closePort, prepareBlocked, plan } = driver;
  return {
    // Read through, not copied: a driver may work them out each time (its credentials).
    get id() {
      return driver.id;
    },
    get label() {
      return driver.label;
    },
    get description() {
      return driver.description;
    },
    get credentials() {
      return driver.credentials;
    },
    get defaultEnabled() {
      return driver.defaultEnabled;
    },
    capabilities: () => driver.capabilities(),
    test: () => bound("test", () => driver.test()),
    prepare: (onProgress, hooks) => bound("prepare", () => driver.prepare(onProgress, hooks)),
    create: (spec) => bound("create", () => driver.create(spec)),
    get: (name) => bound("get", () => driver.get(name)),
    resume: (name) => bound("resume", () => driver.resume(name)),
    stop: (name) => bound("stop", () => driver.stop(name)),
    remove: (name) => bound("remove", () => driver.remove(name)),
    list: () => bound("list", () => driver.list()),
    start: (name, cmd, opts) => bound("start", () => driver.start(name, cmd, opts)),
    exec: (name, cmd) => driver.exec(name, cmd),
    runnerHome: (name) => driver.runnerHome(name),
    ...(nameFor ? { nameFor: (recordId) => nameFor.call(driver, recordId) } : {}),
    ...(prepareBlocked ? { prepareBlocked: () => prepareBlocked.call(driver) } : {}),
    ...(transferGbUsd ? { transferGbUsd: (region) => transferGbUsd.call(driver, region) } : {}),
    ...(plan ? { plan: () => plan.call(driver) } : {}),
    ...(storage ? { storage: (names) => bound("storage", () => storage.call(driver, names)) } : {}),
    ...(hourlyEstimateUsd
      ? { hourlyEstimateUsd: (size, region) => hourlyEstimateUsd.call(driver, size, region) }
      : {}),
    ...(logs ? { logs: (name, id, signal) => logs.call(driver, name, id, signal) } : {}),
    ...(extend
      ? { extend: (name, ms) => bound("extend", () => extend.call(driver, name, ms)) }
      : {}),
    ...(runs ? { runs: (name) => bound("runs", () => runs.call(driver, name)) } : {}),
    ...(setPolicy
      ? {
          setPolicy: (name, policy, opts) =>
            bound("setPolicy", () => setPolicy.call(driver, name, policy, opts)),
        }
      : {}),
    ...(probe
      ? { probe: (name, request) => bound("probe", () => probe.call(driver, name, request)) }
      : {}),
    // A stream, ended by its caller's signal (as `logs`).
    ...(runnerLog ? { runnerLog: (name, signal) => runnerLog.call(driver, name, signal) } : {}),
    ...(driver.publicListen ? { publicListen: driver.publicListen } : {}),
    ...(openPort
      ? { openPort: (name, port) => bound("openPort", () => openPort.call(driver, name, port)) }
      : {}),
    ...(closePort
      ? { closePort: (name, port) => bound("closePort", () => closePort.call(driver, name, port)) }
      : {}),
  };
}
