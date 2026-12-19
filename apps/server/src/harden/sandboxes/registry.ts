import { join } from "node:path";
import type { CloudBackendId, CloudBackendSettings, CloudRunnerSnapshot } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { CloudExecutionBackend } from "./backend";
import { CreatedBook } from "./created-book";
import type { CloudDriverEnv, CloudSandboxDriver } from "./driver";

/** The cloud backends this server can drive, by id; a backend not in it is never offered. */
export type CloudBackends = ReadonlyMap<CloudBackendId, CloudExecutionBackend>;

/** What a driver is made with: where to log, and what it may read of this server. */
export interface CloudDriverOptions {
  log?: (message: string) => void;
  env?: CloudDriverEnv;
  /** This install's id, which labels its sandboxes (`SANDBOX_LABELS.install`). */
  installId?: string;
}

/** What the fake driver's module gives the registry. */
export interface FakeDriverModule {
  FakeSandboxDriver: new (root: string, opts?: CloudDriverOptions) => CloudSandboxDriver;
}

export interface CloudRegistryOptions {
  /** The server has the Fake provider on: only then is the fake backend loaded. */
  fake: boolean;
  /** The server's home; the fake sandboxes' disks are folders under it. */
  home: string;
  log?: (message: string) => void;
  /** The drivers' credentials (the keychain). */
  env?: CloudDriverEnv;
  /** This install's id, which labels its sandboxes. */
  installId?: string;
  /** A backend's settings from the Sandboxes page. */
  settings?: (driver: CloudSandboxDriver) => CloudBackendSettings;
  /** Loads the fake driver's module (tests count the calls). */
  loadFake?: () => Promise<FakeDriverModule>;
  /** A backend's prepared runner snapshots, in the settings file (Vercel keeps one per region). */
  snapshots?: (id: CloudBackendId) => {
    list(): CloudRunnerSnapshot[];
    set(list: CloudRunnerSnapshot[]): void;
  };
}

/** Make the Vercel driver: its SDK is loaded (and installed into `<home>/deps`) on first use. */
async function vercelDriver(
  opts: CloudRegistryOptions,
  region: () => string | null,
  statedPlan: () => string | null,
): Promise<CloudSandboxDriver> {
  const [{ VercelSandboxDriver, vercelRoot }, { vercelSdkClients }, { vercelDriverSeam: seam }] =
    await Promise.all([
      import("./drivers/vercel/driver"),
      import("./drivers/vercel/sdk"),
      import("./drivers/vercel/seam"),
    ]);
  const none = () => ({ list: () => [], set: () => undefined });
  return new VercelSandboxDriver({
    root: vercelRoot(opts.home),
    env: opts.env,
    installId: opts.installId,
    log: opts.log,
    clients:
      seam.clients ??
      vercelSdkClients({
        // A folder of its own: the install is an `npm ci` of a shipped lock (review of C7, M4).
        depsDir: join(opts.home, "deps", "vercel-sdk"),
        onProgress: (line) => opts.log?.(`vercel: ${line}`),
      }),
    snapshots: opts.snapshots ?? none,
    region,
    statedPlan,
    sleep: seam.sleep ?? undefined,
    recipe: seam.recipe ?? undefined,
    bundle: seam.bundle ?? undefined,
    now: seam.now ?? undefined,
  });
}

/** The book of sandboxes this install made on a backend (`created-book.ts`). */
export function createdBookFile(home: string, backend: string): string {
  return join(home, "harden-sandboxes", `${backend}-created.json`);
}

/** Where the fake backend keeps its sandboxes' disks, in the server's home. */
export function fakeSandboxesRoot(home: string): string {
  return join(home, "harden-sandboxes", "fake");
}

/**
 * The drivers this server can use (`docs/codeharden-cloud-sandboxes.md` §3). So far only the
 * fake one, and it is loaded only with the Fake provider on: its module (and the runner code it
 * runs in process) is never imported otherwise. Real providers come in later phases, each
 * behind its settings and credentials.
 */
export async function loadCloudBackends(opts: CloudRegistryOptions): Promise<CloudBackends> {
  const drivers: CloudSandboxDriver[] = [];
  if (opts.fake) {
    try {
      const load = opts.loadFake ?? (() => import("./drivers/fake"));
      const { FakeSandboxDriver } = await load();
      drivers.push(
        new FakeSandboxDriver(fakeSandboxesRoot(opts.home), {
          log: opts.log,
          env: opts.env,
          installId: opts.installId,
        }),
      );
    } catch (error) {
      opts.log?.(`sandboxes: the fake backend couldn't be loaded: ${errorMessage(error)}`);
    }
  }
  const settings = opts.settings;
  // Vercel (C7): always in the app; beside the Fake provider only when a test or the live check
  // asks for it, so development's scripted backend keeps the page to itself.
  const { vercelDriverSeam } = await import("./drivers/vercel/seam");
  if (!opts.fake || vercelDriverSeam.load) {
    try {
      let made: CloudSandboxDriver | null = null;
      made = await vercelDriver(
        opts,
        () => (made && settings ? settings(made).region : null),
        () => (made && settings ? (settings(made).statedPlan ?? null) : null),
      );
      drivers.push(made);
    } catch (error) {
      opts.log?.(`sandboxes: the Vercel backend couldn't be loaded: ${errorMessage(error)}`);
    }
  }
  return new Map(
    drivers.map((driver) => [
      driver.id,
      new CloudExecutionBackend(driver, {
        fake: opts.fake,
        installId: opts.installId,
        log: opts.log,
        settings: settings ? () => settings(driver) : undefined,
        created: new CreatedBook(createdBookFile(opts.home, driver.id), opts.log),
      }),
    ]),
  );
}
