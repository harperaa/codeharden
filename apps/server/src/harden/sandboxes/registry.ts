import { join } from "node:path";
import type { CloudBackendId } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { CloudExecutionBackend } from "./backend";
import type { CloudSandboxDriver } from "./driver";

/** The cloud backends this server can drive, by id; a backend not in it is never offered. */
export type CloudBackends = ReadonlyMap<CloudBackendId, CloudExecutionBackend>;

/** What the fake driver's module gives the registry. */
export interface FakeDriverModule {
  FakeSandboxDriver: new (root: string, log?: (message: string) => void) => CloudSandboxDriver;
}

export interface CloudRegistryOptions {
  /** The server has the Fake provider on: only then is the fake backend loaded. */
  fake: boolean;
  /** The server's home; the fake sandboxes' disks are folders under it. */
  home: string;
  log?: (message: string) => void;
  /** Loads the fake driver's module (tests count the calls). */
  loadFake?: () => Promise<FakeDriverModule>;
}

/** Where the fake backend keeps its sandboxes' disks, in the server's home. */
export function fakeSandboxesRoot(home: string): string {
  return join(home, "harden-sandboxes", "fake");
}

/**
 * The drivers this server can use (`docs/codeharden-cloud-sandboxes.md` §3). Phase C1 has
 * only the fake one, and it is loaded only with the Fake provider on: its module (and the
 * runner code it runs in process) is never imported otherwise. Real providers come in later
 * phases, each behind its settings and credentials.
 */
export async function loadCloudBackends(opts: CloudRegistryOptions): Promise<CloudBackends> {
  const drivers: CloudSandboxDriver[] = [];
  if (opts.fake) {
    try {
      const load = opts.loadFake ?? (() => import("./drivers/fake"));
      const { FakeSandboxDriver } = await load();
      drivers.push(new FakeSandboxDriver(fakeSandboxesRoot(opts.home), opts.log));
    } catch (error) {
      opts.log?.(`sandboxes: the fake backend couldn't be loaded: ${errorMessage(error)}`);
    }
  }
  return new Map(
    drivers.map((driver) => [
      driver.id,
      new CloudExecutionBackend(driver, { fake: opts.fake, log: opts.log }),
    ]),
  );
}
