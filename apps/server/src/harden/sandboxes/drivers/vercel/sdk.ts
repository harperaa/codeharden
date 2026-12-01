import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { VERCEL_SANDBOX_SDK_VERSION } from "@codeden/contracts";
import { acquireInstallLock, resolveNpm, runNpm } from "@codeden/providers";
import {
  httpStatusOf,
  type VercelClient,
  type VercelClientFactory,
  type VercelCommand,
  type VercelCredential,
  type VercelPlan,
  type VercelRoute,
  type VercelRun,
  type VercelSandbox,
  type VercelSandboxInfo,
  type VercelSnapshotInfo,
  type VercelStatus,
} from "./port";
import SDK_LOCK from "./sdk-lock.json";

/**
 * The real `@vercel/sandbox`, installed on demand into `<home>/deps` and pinned (design §9.1,
 * upstream's rule for heavy SDKs), so the app's own package stays lean: nothing installs it until
 * a person turns Vercel on and uses it. Adapted to the driver's port (`port.ts`). The credential
 * is passed to each call and kept nowhere else; the SDK never reads it from the environment here.
 */

export const VERCEL_SDK_PACKAGE = "@vercel/sandbox";

/** The SDK version installed in `depsDir`, or null. */
export function installedVercelSdkVersion(depsDir: string): string | null {
  try {
    const file = join(depsDir, "node_modules", "@vercel", "sandbox", "package.json");
    const version = JSON.parse(readFileSync(file, "utf8")).version;
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

const installing = new Map<string, Promise<void>>();

/** Install the pinned SDK into `depsDir` with npm (it has dependencies, so npm is needed). */
export function installVercelSdk(depsDir: string, onProgress?: (line: string) => void) {
  if (installedVercelSdkVersion(depsDir) === VERCEL_SANDBOX_SDK_VERSION) return Promise.resolve();
  let running = installing.get(depsDir);
  if (!running) {
    running = runInstall(depsDir, onProgress ?? (() => undefined)).finally(() =>
      installing.delete(depsDir),
    );
    installing.set(depsDir, running);
  }
  return running;
}

async function runInstall(depsDir: string, progress: (line: string) => void): Promise<void> {
  mkdirSync(depsDir, { recursive: true });
  const release = await acquireInstallLock(join(depsDir, ".install.lock"), {
    onWait: () => progress("Waiting for another install to finish"),
  });
  try {
    if (installedVercelSdkVersion(depsDir) === VERCEL_SANDBOX_SDK_VERSION) return;
    // Every package pinned with its integrity (the shipped lock), and no install script run:
    // none of them has one (review of C7, M4). This folder is the SDK's alone, since `npm ci`
    // replaces whatever its folder held.
    const lock = sdkLock();
    writeFileSync(join(depsDir, "package.json"), `${JSON.stringify(lock.manifest, null, 2)}\n`);
    writeFileSync(join(depsDir, "package-lock.json"), `${JSON.stringify(lock.lock, null, 2)}\n`);
    const npm = resolveNpm(process.env);
    if (!npm) throw new Error("npm was not found; install Node.js with npm to use Vercel Sandbox");
    const spec = `${VERCEL_SDK_PACKAGE}@${VERCEL_SANDBOX_SDK_VERSION}`;
    progress(`Downloading ${spec} and its pinned dependencies from npm`);
    // In the folder itself, by its real path: a `--prefix` that differs from the working
    // directory only by a symlink (macOS's /tmp, /var) makes npm see two projects.
    await runNpm(npm, ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: realpathSync(depsDir),
      timeoutMs: 300_000,
      onLine: progress,
    });
    if (installedVercelSdkVersion(depsDir) !== VERCEL_SANDBOX_SDK_VERSION) {
      throw new Error(`npm finished but ${spec} is not in ${depsDir}`);
    }
    progress(`Installed ${spec}`);
  } finally {
    release();
  }
}

/**
 * The shipped lockfile (`sdk-lock.json`, made with `npm install --package-lock-only
 * --ignore-scripts` for exactly `@vercel/sandbox@5.0.0`) and the manifest it was made from. A
 * test holds it to the pinned version.
 */
export function sdkLock(): { manifest: object; lock: typeof SDK_LOCK } {
  const root = SDK_LOCK.packages[""];
  return {
    manifest: { name: root.name, private: true, dependencies: root.dependencies },
    lock: SDK_LOCK,
  };
}

// biome-ignore lint/suspicious/noExplicitAny: the SDK is loaded at run time, untyped here.
type Sdk = any;

async function importSdk(depsDir: string): Promise<Sdk> {
  const entry = createRequire(join(depsDir, "package.json")).resolve(VERCEL_SDK_PACKAGE);
  const sdk = await import(pathToFileURL(entry).href);
  if (typeof sdk.Sandbox?.create !== "function") throw new Error(`${entry} has no Sandbox`);
  return sdk;
}

const ms = (value: unknown): number | null =>
  value instanceof Date ? value.getTime() : typeof value === "number" ? value : null;
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

function info(s: Sdk): VercelSandboxInfo {
  return {
    name: String(s.name),
    status: s.status as VercelStatus,
    region: str(s.region),
    vcpus: num(s.vcpus),
    memoryMb: num(s.memory),
    createdAt: ms(s.createdAt) ?? 0,
    statusUpdatedAt: ms(s.statusUpdatedAt),
    expiresAt: ms(s.expiresAt),
    tags: (s.tags as Record<string, string> | undefined) ?? {},
    totalActiveCpuMs: num(s.totalActiveCpuDurationMs),
    totalDurationMs: num(s.totalDurationMs),
    totalIngressBytes: num(s.totalIngressBytes),
    totalEgressBytes: num(s.totalEgressBytes),
  };
}

function command(c: Sdk): VercelCommand {
  return {
    cmdId: String(c.cmdId),
    exitCode: typeof c.exitCode === "number" ? c.exitCode : null,
    writeStdin: (data) => c.writeStdin(data),
    closeStdin: () => c.closeStdin(),
    kill: (signal) => c.kill(signal),
    logs: (signal) => c.logs({ signal }),
    wait: async (signal) => ({ exitCode: Number((await c.wait({ signal })).exitCode) }),
  };
}

function run(r: Sdk): VercelRun {
  return {
    id: String(r.id),
    status: r.status as VercelStatus,
    region: str(r.region),
    vcpus: num(r.vcpus),
    memoryMb: num(r.memory),
    startedAt: num(r.startedAt),
    stoppedAt: num(r.stoppedAt),
    durationMs: num(r.duration),
    activeCpuMs: num(r.activeCpuDurationMs),
    ingressBytes: num(r.networkTransfer?.ingress),
    egressBytes: num(r.networkTransfer?.egress),
    stopReason: str(r.stopReason),
  };
}

/**
 * A handle over the SDK's `Sandbox`. Commands, files, extension and the snapshot go through its
 * current session (`currentSession()`), whose methods fail on a stopped sandbox: the `Sandbox`
 * methods of the same name resume a stopped one and try again (`withResume`), which would start
 * a paid run outside `CloudSandboxes.admit` (review of C7, M1). Only `resume` starts a run.
 */
export function sandbox(s: Sdk): VercelSandbox {
  const session = () => s.currentSession();
  return {
    ...info(s),
    runCommand: async (p) => command(await session().runCommand({ ...p, detached: true })),
    getCommand: async (id) => command(await session().getCommand(id)),
    writeFiles: (files) => session().writeFiles(files),
    stop: async () => {
      await s.stop();
    },
    delete: (opts) => s.delete({ deleteOrphanSnapshots: opts.snapshots }),
    extendTimeout: (duration) => session().extendTimeout(duration),
    snapshot: async (expiration) => {
      const snap = await session().snapshot({ expiration });
      return { snapshotId: String(snap.snapshotId), sizeBytes: num(snap.sizeBytes) };
    },
    runs: async () => {
      const out: VercelRun[] = [];
      for await (const r of await s.listSessions({ sortOrder: "asc" })) out.push(run(r));
      return out;
    },
    updatePolicy: async (networkPolicy, opts) => {
      if (opts.save) await s.update({ networkPolicy });
      else await s.currentSession().update({ networkPolicy });
    },
    routes: routesOf(s),
    setPorts: async (ports) => {
      await s.update({ ports });
      return routesOf(s);
    },
  };
}

/** The current session's routes (`Sandbox.routes`, which throws when there is no session). */
function routesOf(s: Sdk): VercelRoute[] {
  let routes: unknown;
  try {
    routes = s.routes;
  } catch {
    return [];
  }
  if (!Array.isArray(routes)) return [];
  return routes.flatMap((r) =>
    typeof r?.port === "number" && typeof r?.url === "string" ? [{ port: r.port, url: r.url }] : [],
  );
}

const notFound = (error: unknown) => httpStatusOf(error) === 404;

function client(sdk: Sdk, credential: VercelCredential, fetcher: typeof fetch): VercelClient {
  const creds = { ...credential };
  return {
    async create(p) {
      const made = await sdk.Sandbox.create({
        ...creds,
        name: p.name,
        ...(p.source.type === "snapshot" ? { source: p.source } : { image: p.source.image }),
        resources: { vcpus: p.vcpus },
        ...(p.region ? { region: p.region } : {}),
        timeout: p.timeoutMs,
        networkPolicy: p.networkPolicy,
        tags: p.tags,
        persistent: p.persistent,
        ...(p.snapshotExpirationMs !== undefined
          ? { snapshotExpiration: p.snapshotExpirationMs }
          : {}),
        ...(p.keepLastSnapshots
          ? { keepLastSnapshots: { count: p.keepLastSnapshots, deleteEvicted: true } }
          : {}),
      });
      return sandbox(made);
    },
    async get(name) {
      try {
        return sandbox(await sdk.Sandbox.get({ ...creds, name, resume: false }));
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
    },
    async resume(name) {
      return sandbox(await sdk.Sandbox.get({ ...creds, name, resume: true }));
    },
    async list(tag) {
      const out: VercelSandboxInfo[] = [];
      for await (const s of await sdk.Sandbox.list({ ...creds, tags: { [tag.key]: tag.value } })) {
        out.push(info(s));
      }
      return out;
    },
    async snapshot(id) {
      try {
        const s = await sdk.Snapshot.get({ ...creds, snapshotId: id });
        return {
          id: String(s.snapshotId),
          status: s.status,
          sizeBytes: num(s.sizeBytes),
          expiresAt: ms(s.expiresAt),
          region: str(s.regions?.[0]) ?? null,
        };
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
    },
    async snapshots(name) {
      const out: VercelSnapshotInfo[] = [];
      for await (const s of await sdk.Snapshot.list({ ...creds, name })) {
        out.push({
          id: String(s.id ?? s.snapshotId),
          status: s.status,
          sizeBytes: num(s.sizeBytes),
          expiresAt: ms(s.expiresAt),
          region: str(s.region),
          createdAt: ms(s.createdAt),
        });
      }
      return out;
    },
    async deleteSnapshot(id) {
      try {
        await (await sdk.Snapshot.get({ ...creds, snapshotId: id })).delete();
      } catch (error) {
        if (!notFound(error)) throw error;
      }
    },
    async plan(): Promise<VercelPlan> {
      const res = await fetcher(
        `https://api.vercel.com/v2/teams/${encodeURIComponent(creds.teamId)}`,
        {
          headers: { authorization: `Bearer ${creds.token}` },
        },
      );
      if (!res.ok) return null;
      const plan = ((await res.json()) as { billing?: { plan?: unknown } }).billing?.plan;
      return plan === "hobby" || plan === "pro" || plan === "enterprise" ? plan : null;
    },
  };
}

/**
 * Clients over the real SDK in `depsDir`, installing it first when needed. `fetcher` reads the
 * team's plan (tests and the live check may give their own).
 */
export function vercelSdkClients(opts: {
  depsDir: string;
  onProgress?: (line: string) => void;
  fetch?: typeof fetch;
}): VercelClientFactory {
  let loaded: Promise<Sdk> | undefined;
  return async (credential) => {
    loaded ??= installVercelSdk(opts.depsDir, opts.onProgress)
      .then(() => importSdk(opts.depsDir))
      .catch((error: unknown) => {
        loaded = undefined;
        throw error;
      });
    return client(await loaded, credential, opts.fetch ?? fetch);
  };
}
