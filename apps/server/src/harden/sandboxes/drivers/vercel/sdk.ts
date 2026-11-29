import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  type VercelRun,
  type VercelSandbox,
  type VercelSandboxInfo,
  type VercelStatus,
} from "./port";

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
    const manifest = join(depsDir, "package.json");
    try {
      readFileSync(manifest);
    } catch {
      writeFileSync(
        manifest,
        `${JSON.stringify({ name: "codeden-deps", private: true }, null, 2)}\n`,
      );
    }
    const npm = resolveNpm(process.env);
    if (!npm) throw new Error("npm was not found; install Node.js with npm to use Vercel Sandbox");
    const spec = `${VERCEL_SDK_PACKAGE}@${VERCEL_SANDBOX_SDK_VERSION}`;
    progress(`Downloading ${spec} from npm`);
    await runNpm(
      npm,
      ["install", spec, "--no-audit", "--no-fund", "--save-exact", "--prefix", depsDir],
      { cwd: depsDir, timeoutMs: 300_000, onLine: progress },
    );
    if (installedVercelSdkVersion(depsDir) !== VERCEL_SANDBOX_SDK_VERSION) {
      throw new Error(`npm finished but ${spec} is not in ${depsDir}`);
    }
    progress(`Installed ${spec}`);
  } finally {
    release();
  }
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

function sandbox(s: Sdk): VercelSandbox {
  return {
    ...info(s),
    runCommand: async (p) => command(await s.runCommand({ ...p, detached: true })),
    getCommand: async (id) => command(await s.getCommand(id)),
    writeFiles: (files) => s.writeFiles(files),
    stop: async () => {
      await s.stop();
    },
    delete: (opts) => s.delete({ deleteOrphanSnapshots: opts.snapshots }),
    extendTimeout: (duration) => s.extendTimeout(duration),
    snapshot: async (expiration) => {
      const snap = await s.snapshot({ expiration });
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
  };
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
