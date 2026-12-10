import {
  type HardenPolicyApplied,
  type HardenRepoProtection,
  type HardenSignInHolder,
  HardenSignInStopped,
  type HardenSignInTest,
  type HardenSignInView,
  isCloudBackendId,
  SetHardenEndpoint,
  SetHardenKeyDelivery,
  SetHardenSandboxCredential,
  SetHardenSignInUse,
  TestHardenSignIn,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../../routes/validate";
import { isRemoteRequest } from "../../../security";
import type { AppServices } from "../../../services/container";
import { notFound, ServiceError } from "../../../services/errors";
import { hardenLifecycleOf } from "../hooks";
import { applyKeyDelivery } from "../injection/apply";
import { keyDeliveryView } from "../injection/keys";
import { canInject } from "../injection/lanes";
import { thisComputerOnly } from "../page-settings";
import { HardenSandboxService } from "../wrapper";
import { testSignInInSandbox } from "./check";
import { assertUse } from "./credentials";

/** The last sign-in test of each provider, per server (in memory: a restart forgets them). */
const TESTS = new WeakMap<object, Map<string, HardenSignInTest>>();

/** What a sandbox stop needs: the page's own Stop (`SandboxesPageLive.stop`). */
export type StopSandbox = (backend: string, name: string) => Promise<void>;

/**
 * Provider sign-in for sandboxes on the Sandboxes page (§9.2, phase C6), under
 * `/api/harden/sandboxes`: each provider's credential for sandboxes (whether one is stored,
 * never its value), which one is used, a test in a throwaway sandbox, and the sandboxes that
 * still hold it. Values, the choice and the test (it makes a sandbox, review fixes 2) are this
 * computer only; another device sees the page and stops the sandboxes holding one. No agent
 * reaches these routes (`/api`
 * never takes a session's MCP token). Also each GitHub project's default branch protection.
 */
export function hardenSignInRoutes(s: AppServices, stop: StopSandbox) {
  const sandboxesOf = () => {
    const sandboxes = s.sandboxes;
    if (!(sandboxes instanceof HardenSandboxService)) {
      throw new ServiceError(404, "not_found", "Sandboxes aren't available here");
    }
    return sandboxes;
  };
  const testsOf = (sandboxes: HardenSandboxService) => {
    let map = TESTS.get(sandboxes);
    if (!map) {
      map = new Map();
      TESTS.set(sandboxes, map);
    }
    return map;
  };
  /** Running sandboxes of the provider's sessions: their runners hold what they were sent. */
  const holders = (sandboxes: HardenSandboxService, provider: string): HardenSignInHolder[] =>
    sandboxes.records().flatMap((record) => {
      if (record.home || record.state === "deleted" || !record.sandboxRef || !record.sessionId) {
        return [];
      }
      if (sandboxes.hub.client(record.id)?.status.state !== "connected") return [];
      const session = s.sessionRepo.find(record.sessionId)?.session;
      if (session?.provider !== provider) return [];
      return [{ backend: record.backend, name: record.sandboxRef, sessionId: record.sessionId }];
    });
  const view = async (remote: boolean): Promise<HardenSignInView> => {
    const sandboxes = sandboxesOf();
    const tests = testsOf(sandboxes);
    const testPlaces: HardenSignInView["testPlaces"] = [];
    if ((await sandboxes.hardenDockerStatus())?.available) {
      testPlaces.push({ backend: "docker", label: "Docker" });
    }
    for (const backend of await sandboxes.cloud.all()) {
      if ((await sandboxes.cloud.status(backend.id)).available) {
        testPlaces.push({ backend: backend.id, label: backend.driver.label });
      }
    }
    const injectors = (await sandboxes.cloud.all())
      .filter((backend) => canInject(backend))
      .map((backend) => backend.driver.label);
    return {
      providers: await sandboxes.signIn.view(
        (provider) => holders(sandboxes, provider),
        (provider) => tests.get(provider) ?? null,
        {
          fake: sandboxes.fake,
          delivery: (provider) => keyDeliveryView(sandboxes.signIn, provider, injectors),
        },
      ),
      keychain: sandboxes.config.keychain,
      remote,
      testPlaces,
    };
  };
  const local = (remote: boolean, what: string) => {
    if (remote) throw thisComputerOnly(what);
  };
  const applyDeps = (sandboxes: HardenSandboxService) => ({
    sandboxes,
    session: (id: string) => s.sessionRepo.find(id)?.session,
    project: (id: string) => {
      try {
        return s.projects.get(id);
      } catch {
        return undefined;
      }
    },
  });
  /** A provider whose key is at the proxy: a changed key or choice is laid on its sandboxes now. */
  const relay = async (provider: string) => {
    const sandboxes = sandboxesOf();
    if (sandboxes.signIn.delivery(provider) !== "proxy") return undefined;
    return applyKeyDelivery(applyDeps(sandboxes), provider);
  };
  const answer = async (remote: boolean, applied?: HardenPolicyApplied) => ({
    ...(await view(remote)),
    ...(applied ? { applied } : {}),
  });
  return new Hono()
    .get("/sign-in", async (c) => c.json<HardenSignInView>(await view(isRemoteRequest(c))))
    .put("/sign-in/:provider/options/:option", jsonBody(SetHardenSandboxCredential), async (c) => {
      const remote = isRemoteRequest(c);
      local(remote, "provider sign-in for sandboxes");
      const provider = c.req.param("provider");
      await sandboxesOf().signIn.set(provider, c.req.param("option"), c.req.valid("json").value);
      return c.json<HardenSignInView>(await answer(remote, await relay(provider)));
    })
    .delete("/sign-in/:provider/options/:option", async (c) => {
      const remote = isRemoteRequest(c);
      local(remote, "provider sign-in for sandboxes");
      const provider = c.req.param("provider");
      await sandboxesOf().signIn.remove(provider, c.req.param("option"));
      // At the proxy the key sits in the sandboxes' policies: it comes off them now.
      return c.json<HardenSignInView>(await answer(remote, await relay(provider)));
    })
    .put("/sign-in/:provider/endpoint", jsonBody(SetHardenEndpoint), async (c) => {
      // OpenCode's OpenAI-compatible endpoint: base URL, provider id and models (never its key).
      const remote = isRemoteRequest(c);
      local(remote, "provider sign-in for sandboxes");
      const provider = c.req.param("provider");
      sandboxesOf().signIn.setEndpoint(provider, c.req.valid("json").settings);
      return c.json<HardenSignInView>(await answer(remote, await relay(provider)));
    })
    .put("/sign-in/:provider/use", jsonBody(SetHardenSignInUse), async (c) => {
      const remote = isRemoteRequest(c);
      local(remote, "which sign-in sandboxes use");
      const { signIn } = sandboxesOf();
      const provider = c.req.param("provider");
      const { use } = c.req.valid("json");
      assertUse(signIn.spec(provider), use);
      signIn.setUse(provider, use);
      return c.json<HardenSignInView>(await answer(remote, await relay(provider)));
    })
    .put("/sign-in/:provider/delivery", jsonBody(SetHardenKeyDelivery), async (c) => {
      const remote = isRemoteRequest(c);
      local(remote, "where a key is delivered in sandboxes");
      const sandboxes = sandboxesOf();
      const provider = c.req.param("provider");
      const { mode } = c.req.valid("json");
      if (mode === "proxy") {
        const injectors = (await sandboxes.cloud.all()).filter((b) => canInject(b));
        const state = keyDeliveryView(
          sandboxes.signIn,
          provider,
          injectors.map((b) => b.driver.label),
        );
        if (state.proxy !== "available") {
          throw new ServiceError(400, "proxy_unavailable", state.reason ?? "Not available");
        }
      }
      sandboxes.signIn.setDelivery(provider, mode);
      const applied = await applyKeyDelivery(applyDeps(sandboxes), provider);
      return c.json<HardenSignInView>(await answer(remote, applied));
    })
    .post("/sign-in/:provider/test", jsonBody(TestHardenSignIn), async (c) => {
      local(isRemoteRequest(c), "testing a sign-in in a sandbox");
      const sandboxes = sandboxesOf();
      const provider = c.req.param("provider");
      sandboxes.signIn.spec(provider);
      // The lifecycle's clock (tests move it), else the real one.
      const lifecycle = hardenLifecycleOf(sandboxes);
      const now = lifecycle ? () => lifecycle.now() : () => Date.now();
      const result = await testSignInInSandbox(
        sandboxes,
        provider,
        c.req.valid("json").backend,
        now,
      );
      testsOf(sandboxes).set(provider, result);
      return c.json<HardenSignInTest>(result);
    })
    .post("/sign-in/:provider/stop-sandboxes", async (c) => {
      const sandboxes = sandboxesOf();
      const provider = c.req.param("provider");
      sandboxes.signIn.spec(provider);
      const stopped: HardenSignInHolder[] = [];
      for (const holder of holders(sandboxes, provider)) {
        await stop(holder.backend, holder.name);
        stopped.push(holder);
      }
      return c.json<HardenSignInStopped>(HardenSignInStopped.parse({ stopped }));
    })
    .get("/projects/:id/protection", async (c) => {
      const sandboxes = sandboxesOf();
      const project = s.projects.get(c.req.param("id"));
      if (project.kind !== "github") throw notFound("Not a GitHub project", "not_github");
      const refresh = c.req.query("refresh") === "1";
      const read = await sandboxes.protection?.read(project, { refresh });
      if (!read) throw notFound("Protection can't be read here", "not_available");
      return c.json<HardenRepoProtection>(read);
    });
}

/** Whether a backend id names a sandbox the page can stop (Docker or a cloud backend). */
export function isSandboxBackend(backend: string): boolean {
  return backend === "docker" || isCloudBackendId(backend);
}
