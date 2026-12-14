import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CloudNetworkPolicy,
  hardenSandboxRefFor,
  type Project,
  type RunnerCommand,
  type RunnerRecord,
  restrictedNetwork,
  type Session,
} from "@codeden/contracts";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../../src/harden/sandboxes/backend";
import { VercelSandboxDriver } from "../../src/harden/sandboxes/drivers/vercel/driver";
import { type GitBrokerDeps, GitTokenBroker } from "../../src/harden/sandboxes/injection/github";
import { ProxyKeys } from "../../src/harden/sandboxes/injection/keys";
import { type LaneDeps, PolicyLanes } from "../../src/harden/sandboxes/injection/lanes";
import { ProviderSignIn } from "../../src/harden/sandboxes/sign-in/credentials";
import { HardenSignInStore } from "../../src/harden/sandboxes/sign-in/store";
import type { HardenSandboxService } from "../../src/harden/sandboxes/wrapper";
import { MemorySecretStore } from "../../src/services/secrets";
import { FakeVercel } from "./fake-vercel";

/**
 * One Vercel sandbox over the scripted SDK with its proxy, the policy lanes and the GitHub token
 * broker, for the final review's C8 tests: no network, no account, no real waits. The tokens are
 * distinctive fakes, so a grep finds them wherever they leak.
 */

export const PROXY_GITHUB_TOKEN = "ghp_FAKEfinalGITHUBtokenNOTreal0987654321";
export const PROXY_INSTALL = "install-final";
export const PROXY_SESSION = "22222222-2222-4222-8222-222222222222";
export const PROXY_URL = "https://github.com/acme/app.git";

export interface ProxyEnv {
  dir: string;
  fake: FakeVercel;
  driver: VercelSandboxDriver;
  backend: CloudExecutionBackend;
  lanes: PolicyLanes;
  broker: GitTokenBroker;
  keys: ProxyKeys;
  signIn: ProviderSignIn;
  sandboxes: HardenSandboxService;
  name: string;
  record: RunnerRecord;
  session: Session;
  project: Project;
  stops: string[];
  logs: string[];
}

export const proxyCredential = {
  scope: "https://github.com",
  username: "x-access-token",
  password: PROXY_GITHUB_TOKEN,
};

/** A push of the session's own branch, as the push rule makes it. */
export function proxyPush(extra: Partial<RunnerCommand> = {}): RunnerCommand {
  return {
    name: "harden.git.push",
    cwd: "/vercel/.codeharden/work",
    url: PROXY_URL,
    branch: "codeden/feature",
    credential: proxyCredential,
    ...extra,
  } as RunnerCommand;
}

export async function makeProxyEnv(
  opts: {
    failClosed?: LaneDeps["failClosed"];
    refusal?: LaneDeps["refusal"];
    broker?: Partial<GitBrokerDeps>;
  } = {},
): Promise<ProxyEnv> {
  const dir = mkdtempSync(join(tmpdir(), "harden-final-c8-"));
  const fake = new FakeVercel(join(dir, "cloud"));
  fake.proxy.validTokens.add(PROXY_GITHUB_TOKEN);
  const logs: string[] = [];
  const secrets: Record<string, string> = {
    "harden.vercel.token": "vcp_FAKE-final-vercel-token",
    "harden.vercel.team-id": "team_test",
    "harden.vercel.project-id": "prj_test",
  };
  const driver = new VercelSandboxDriver({
    root: join(dir, "driver"),
    env: { secret: async (key) => secrets[key] ?? null },
    installId: PROXY_INSTALL,
    log: (line) => logs.push(line),
    clients: fake.clients,
    snapshots: () => ({ list: () => [], set: () => undefined }),
    sleep: async () => undefined,
  });
  const backend = new CloudExecutionBackend(driver, { fake: true, installId: PROXY_INSTALL });
  const session = {
    id: PROXY_SESSION,
    provider: "codex",
    projectId: "proj-1",
    role: "agent",
    branch: "codeden/feature",
    rootThreadId: "thread-1",
    issue: null,
    pr: null,
    automationRunId: null,
  } as unknown as Session;
  const project = {
    id: "proj-1",
    kind: "github",
    github: { owner: "acme", repo: "app", defaultBranch: "main" },
  } as unknown as Project;
  const base: CloudNetworkPolicy = restrictedNetwork({ providerHosts: [], extraHosts: [] });
  const { name } = await driver.create({
    recordId: "rec-final",
    sessionId: PROXY_SESSION,
    projectId: project.id,
    image: "snap_runner",
    size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU · 2 GB" },
    region: null,
    labels: {
      [SANDBOX_LABELS.install]: PROXY_INSTALL,
      [SANDBOX_LABELS.session]: PROXY_SESSION,
      [SANDBOX_LABELS.project]: project.id,
      [SANDBOX_LABELS.record]: "rec-final",
    },
    network: base,
  });
  const stops: string[] = [];
  const lanes = new PolicyLanes({
    failClosed:
      opts.failClosed ??
      (async (target, reason) => {
        stops.push(reason);
        await target.backend.stop(hardenSandboxRefFor(target.backend.id, target.name));
      }),
    refusal: opts.refusal,
    sleep: async () => undefined,
    log: (line) => logs.push(line),
  });
  const store = new HardenSignInStore(dir);
  const signIn = new ProviderSignIn({ secrets: new MemorySecretStore(), store, now: () => 0 });
  const keys = new ProxyKeys({ signIn, lanes });
  const record = {
    id: "rec-final",
    backend: "vercel-sandbox",
    sandboxRef: name,
    sessionId: PROXY_SESSION,
    projectId: project.id,
    home: false,
    state: "connected",
  } as unknown as RunnerRecord;
  const sandboxes = {
    cloud: {
      backend: async () => backend,
      all: async () => [backend],
      networkFor: () => base,
    },
    records: () => [record],
    hub: { client: () => undefined },
    delivery: null,
    signIn,
  } as unknown as HardenSandboxService;
  const broker = new GitTokenBroker({
    sandboxes,
    lanes,
    session: () => session,
    project: () => project,
    ...opts.broker,
  });
  return {
    dir,
    fake,
    driver,
    backend,
    lanes,
    broker,
    keys,
    signIn,
    sandboxes,
    name,
    record,
    session,
    project,
    stops,
    logs,
  };
}
