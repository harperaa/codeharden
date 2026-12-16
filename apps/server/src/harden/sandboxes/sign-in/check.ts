import { randomBytes, randomUUID } from "node:crypto";
import {
  CODEDEN_VERSION,
  type HardenSignInTest,
  hardenSandboxRefFor,
  isCloudBackendId,
  type SandboxRef,
  sandboxRefFor,
} from "@codeden/contracts";
import type { ExecutionBackend } from "../../../execution/backend";
import { SANDBOX_HOME } from "../../../execution/docker/args";
import { DEFAULT_SANDBOX_LIMITS } from "../../../execution/sandboxes";
import { badRequest, errorMessage, ServiceError } from "../../../services/errors";
import { CloudExecutionBackend, SIGN_IN_TEST_PROJECT } from "../backend";
import { sandboxNetwork } from "../network";
import type { HardenSandboxService } from "../wrapper";
import { claimSignInTest } from "./test-gate";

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
  // What this test is sent, read now: a result is shown only while it is still what's in use.
  const tested = sandboxes.signIn.tested(provider);
  const done = (
    part: Omit<HardenSignInTest, "provider" | "backend" | "checkedAt" | "tested">,
  ): HardenSignInTest => ({
    provider,
    backend: backendId,
    tested,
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
  const release = claimSignInTest(sandboxes, now());
  const key = `sign-in-${randomBytes(4).toString("hex")}`;
  try {
    if (backend instanceof CloudExecutionBackend) sandboxes.cloud.assertAdmitted(backend, key);
  } catch (error) {
    release();
    throw error;
  }
  const env = await sandboxes.signIn.envFor(provider).catch((error: unknown) => {
    release();
    if (backend instanceof CloudExecutionBackend) sandboxes.capacity.release(backend.id, key);
    throw error;
  });
  const recordId = `signin-${randomBytes(4).toString("hex")}`;
  const since = now();
  let ref: SandboxRef | null = null;
  try {
    const { image } = await backend.prepare((line) => sandboxes.note(`${backendId}: ${line}`));
    const limits = sandboxes.sandboxLimits ?? DEFAULT_SANDBOX_LIMITS;
    const box = {
      recordId,
      // A throwaway: no session or project of this install is its own. The project label says
      // it is a sign-in test, so the sweep removes one this test couldn't (F7).
      sessionId: randomUUID(),
      projectId: SIGN_IN_TEST_PROJECT,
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
              sandboxes.signIn.apiHosts(provider),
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
    if (backend instanceof CloudExecutionBackend) {
      // The same wait as a session's start, saying why when its runner doesn't answer.
      await sandboxes.cloud.handshake(backend, ref.container, client, "testing the sign-in");
    } else {
      await withTimeout(client.start(), CONNECT_MS, "The test sandbox's runner didn't answer");
    }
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
    await removeTestSandboxes(sandboxes, backend, recordId, ref, since);
    if (backend instanceof CloudExecutionBackend) sandboxes.capacity.release(backend.id, key);
    release();
  }
}

/**
 * Remove the test's sandbox on every exit path (F7): the one it was given and any other the
 * backend lists with the test's record label (a provisioning that failed after its provider
 * made the sandbox returns none). Removed, not stopped: a test leaves no disk behind. One that
 * can't be removed now is noted; the sweep removes sign-in sandboxes it finds later.
 */
async function removeTestSandboxes(
  sandboxes: HardenSandboxService,
  backend: ExecutionBackend,
  recordId: string,
  ref: SandboxRef | null,
  since: number,
): Promise<void> {
  const names = new Set<string>(ref ? [ref.container] : []);
  try {
    for (const s of await backend.list()) if (s.recordId === recordId) names.add(s.container);
  } catch (error) {
    sandboxes.note(`sandboxes: the test's sandboxes can't be listed: ${errorMessage(error)}`);
  }
  for (const name of names) {
    const cloud = backend instanceof CloudExecutionBackend ? backend : null;
    if (cloud) await sandboxes.cloud.finish(cloud, name, undefined, undefined, { since });
    const target = cloud ? hardenSandboxRefFor(cloud.id, name) : sandboxRefFor(name);
    await backend
      .remove(target)
      .catch((error: unknown) =>
        sandboxes.note(`sandboxes: test sandbox ${name} isn't removed yet: ${errorMessage(error)}`),
      );
  }
}
