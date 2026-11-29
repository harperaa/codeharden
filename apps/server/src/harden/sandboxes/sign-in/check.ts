import { randomBytes, randomUUID } from "node:crypto";
import {
  CODEDEN_VERSION,
  type HardenSignInTest,
  hardenSandboxRefFor,
  isCloudBackendId,
  type SandboxRef,
} from "@codeden/contracts";
import type { ExecutionBackend } from "../../../execution/backend";
import { SANDBOX_HOME } from "../../../execution/docker/args";
import { DEFAULT_SANDBOX_LIMITS } from "../../../execution/sandboxes";
import { badRequest, errorMessage, ServiceError } from "../../../services/errors";
import { CloudExecutionBackend } from "../backend";
import { sandboxNetwork } from "../network";
import type { HardenSandboxService } from "../wrapper";

/** How long the throwaway sandbox's runner may take to answer. */
const CONNECT_MS = 120_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The Sandboxes page's sign-in test (§9.2, phase C6): a throwaway sandbox on `backend` (Docker
 * or a cloud backend that can be used now, through the same gate as any start), whose runner is
 * sent the provider's credential over the link as a session's would be, then runs the CLI's
 * `--version` and its own sign-in status (never a model call). The sandbox is removed afterwards,
 * whatever happened, and its run is booked. The result says only what the CLI reported.
 */
export async function testSignInInSandbox(
  sandboxes: HardenSandboxService,
  provider: string,
  backendId: string,
  now: () => number,
): Promise<HardenSignInTest> {
  const spec = sandboxes.signIn.spec(provider);
  const backend: ExecutionBackend | undefined =
    backendId === "docker"
      ? sandboxes.docker
      : isCloudBackendId(backendId)
        ? await sandboxes.cloud.backend(backendId)
        : undefined;
  if (!backend) throw badRequest(`Sign-in can't be tested on ${backendId} here`, "unknown_backend");
  const done = (part: Omit<HardenSignInTest, "provider" | "backend" | "checkedAt">) => ({
    provider,
    backend: backendId,
    checkedAt: new Date(now()).toISOString(),
    ...part,
  });
  if (backend instanceof CloudExecutionBackend) {
    const status = await sandboxes.cloud.status(backend.id);
    if (!status.available) {
      const reason = [status.reason, status.fix].filter(Boolean).join(". ");
      throw new ServiceError(
        400,
        "backend_unavailable",
        reason || `${backendId} can't be used now`,
      );
    }
  } else {
    const status = await sandboxes.hardenDockerStatus();
    if (!status?.available) {
      throw new ServiceError(
        400,
        "backend_unavailable",
        status?.reason ?? "Docker isn't available",
      );
    }
  }
  const env = await sandboxes.signIn.envFor(provider);
  const key = `sign-in-${randomBytes(4).toString("hex")}`;
  if (backend instanceof CloudExecutionBackend) sandboxes.cloud.assertAdmitted(backend, key);
  const recordId = `signin-${randomBytes(4).toString("hex")}`;
  const since = now();
  let ref: SandboxRef | null = null;
  try {
    const { image } = await backend.prepare((line) => sandboxes.note(`${backendId}: ${line}`));
    const limits = sandboxes.sandboxLimits ?? DEFAULT_SANDBOX_LIMITS;
    const box = {
      recordId,
      // A throwaway: no session or project of this install is its own.
      sessionId: randomUUID(),
      projectId: "sign-in-check",
      image,
      cpus: limits.cpus,
      memoryMb: limits.memoryMb,
      fake: sandboxes.fake,
    };
    // Restricted to what the CLI's status check needs: the base list and its provider's API.
    ref =
      backend instanceof CloudExecutionBackend
        ? await backend.provision(box, {
            network: sandboxNetwork(
              { network: "restricted", extraHosts: [] },
              { network: null },
              provider,
            ),
          })
        : await backend.provision(box);
    const dir =
      backend instanceof CloudExecutionBackend
        ? backend.driver.runnerHome(ref.container)
        : SANDBOX_HOME;
    const client = sandboxes.hub.add({
      id: recordId,
      backend: backend.id,
      link: backend.openLink(ref),
      dir,
      lockFile: `${dir}/runner/runner.json`,
      launch: null,
      sandboxRef: ref.container,
      projectId: null,
      sessionId: null,
      imageVersion: CODEDEN_VERSION,
    });
    await withTimeout(client.start(), CONNECT_MS, "The test sandbox's runner didn't answer");
    await client.request(
      { name: "harden.credentials", providers: env ? { [provider]: env } : {} },
      30_000,
    );
    const checked = await client.request({ name: "harden.signIn.check", provider }, 90_000);
    const ok = checked.auth === "signed_in";
    sandboxes.note(`sandboxes: ${spec.label} sign-in test on ${backendId}: ${checked.auth}`);
    return done({ ok, version: checked.version, auth: checked.auth, detail: checked.detail });
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    return done({
      ok: false,
      version: null,
      auth: "unknown",
      detail: errorMessage(error).slice(0, 2000),
    });
  } finally {
    await sandboxes.hub.remove(recordId, { deleted: true }).catch(() => undefined);
    if (ref) {
      if (backend instanceof CloudExecutionBackend) {
        await sandboxes.cloud.finish(backend, ref.container, undefined, undefined, { since });
      }
      await backend
        .remove(
          backend instanceof CloudExecutionBackend
            ? hardenSandboxRefFor(backend.id, ref.container)
            : ref,
        )
        .catch((error: unknown) =>
          sandboxes.note(`sandboxes: test sandbox ${ref?.container}: ${errorMessage(error)}`),
        );
    }
    if (backend instanceof CloudExecutionBackend) sandboxes.capacity.release(backend.id, key);
  }
}
