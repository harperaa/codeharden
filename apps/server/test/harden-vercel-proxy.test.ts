import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CloudNetworkPolicy,
  HARDEN_PLACEHOLDER,
  hardenSandboxRefFor,
  type Project,
  type RunnerCommand,
  type RunnerRecord,
  restrictedNetwork,
  type Session,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import { applyNetworkChange } from "../src/harden/sandboxes/injection/apply";
import { basicAuth, GitTokenBroker, githubRepo } from "../src/harden/sandboxes/injection/github";
import { ProxyKeys } from "../src/harden/sandboxes/injection/keys";
import { PolicyLanes } from "../src/harden/sandboxes/injection/lanes";
import {
  hardenRunnerHooks,
  registerSandboxRunnerHandlers,
} from "../src/harden/sandboxes/runner-hooks";
import { readRunnerLog } from "../src/harden/sandboxes/runner-log";
import { ProviderSignIn } from "../src/harden/sandboxes/sign-in/credentials";
import { HardenSignInStore } from "../src/harden/sandboxes/sign-in/store";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { MemorySecretStore } from "../src/services/secrets";
import { FakeVercel } from "./support/fake-vercel";

/**
 * Credentials at Vercel's proxy (phase C8) over the scripted SDK: no network, no account, no real
 * timers (every wait is given a sleep that returns at once). The GitHub token, the Vercel token
 * and the provider key are distinctive fakes, so a grep finds any of them wherever it leaked: what
 * the runner was sent, every call the SDK was given but the policy updates, the logs, the notes.
 */

const VERCEL_TOKEN = "vcp_FAKE-c8-vercel-token-NOT-REAL";
const GITHUB_TOKEN = "ghp_FAKEc8githubTOKENnotREAL1234567890";
const KEY = "sk-FAKE-c8-openai-key-NOT-REAL-0123456789";
const INSTALL = "install-c8";
const SESSION = "11111111-1111-4111-8111-111111111111";
const URL = "https://github.com/acme/app.git";

interface Env {
  dir: string;
  fake: FakeVercel;
  driver: VercelSandboxDriver;
  backend: CloudExecutionBackend;
  lanes: PolicyLanes;
  broker: GitTokenBroker;
  keys: ProxyKeys;
  signIn: ProviderSignIn;
  store: HardenSignInStore;
  sandboxes: HardenSandboxService;
  network: { base: CloudNetworkPolicy };
  name: string;
  record: RunnerRecord;
  stops: string[];
  logs: string[];
  sent: RunnerCommand[];
}

const session = { id: SESSION, provider: "codex", projectId: "proj-1", role: "agent" } as Session;
const project = {
  id: "proj-1",
  kind: "github",
  github: { owner: "acme", repo: "app", defaultBranch: "main" },
} as unknown as Project;

async function makeEnv(): Promise<Env> {
  const dir = mkdtempSync(join(tmpdir(), "harden-proxy-"));
  const fake = new FakeVercel(join(dir, "cloud"));
  fake.proxy.validTokens.add(GITHUB_TOKEN);
  fake.proxy.validTokens.add(KEY);
  const logs: string[] = [];
  const secrets: Record<string, string> = {
    "harden.vercel.token": VERCEL_TOKEN,
    "harden.vercel.team-id": "team_test",
    "harden.vercel.project-id": "prj_test",
  };
  const driver = new VercelSandboxDriver({
    root: join(dir, "driver"),
    env: { secret: async (key) => secrets[key] ?? null },
    installId: INSTALL,
    log: (line) => logs.push(line),
    clients: fake.clients,
    snapshots: () => ({ list: () => [], set: () => undefined }),
    sleep: async () => undefined,
  });
  const backend = new CloudExecutionBackend(driver, { fake: true, installId: INSTALL });
  const network = {
    base: restrictedNetwork({ providerHosts: ["api.openai.com"], extraHosts: [] }),
  };
  const { name } = await driver.create({
    recordId: "rec-c8",
    sessionId: SESSION,
    projectId: project.id,
    image: "snap_runner",
    size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU · 2 GB" },
    region: null,
    labels: {
      [SANDBOX_LABELS.install]: INSTALL,
      [SANDBOX_LABELS.session]: SESSION,
      [SANDBOX_LABELS.project]: project.id,
      [SANDBOX_LABELS.record]: "rec-c8",
    },
    network: network.base,
  });
  const stops: string[] = [];
  const lanes = new PolicyLanes({
    failClosed: async (target, reason) => {
      stops.push(reason);
      await target.backend.stop(hardenSandboxRefFor(target.backend.id, target.name));
    },
    sleep: async () => undefined,
    log: (line) => logs.push(line),
  });
  const store = new HardenSignInStore(dir);
  const signIn = new ProviderSignIn({ secrets: new MemorySecretStore(), store, now: () => 0 });
  const keys = new ProxyKeys({ signIn, lanes });
  const record = {
    id: "rec-c8",
    backend: "vercel-sandbox",
    sandboxRef: name,
    sessionId: SESSION,
    projectId: project.id,
    home: false,
    state: "connected",
  } as unknown as RunnerRecord;
  const sandboxes = {
    cloud: {
      backend: async () => backend,
      all: async () => [backend],
      networkFor: () => network.base,
    },
    records: () => [record],
    hub: { client: () => undefined },
    delivery: null,
    injection: { lanes, keys },
    signIn,
  } as unknown as HardenSandboxService;
  const broker = new GitTokenBroker({
    sandboxes,
    lanes,
    session: () => session,
    project: () => project,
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
    store,
    sandboxes,
    network,
    name,
    record,
    stops,
    logs,
    sent: [],
  };
}

let env: Env;
beforeEach(async () => {
  env = await makeEnv();
});
afterEach(async () => {
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
});

const credential = {
  scope: "https://github.com",
  username: "x-access-token",
  password: GITHUB_TOKEN,
};
const clone: RunnerCommand = {
  name: "workspace.prepare",
  sessionId: SESSION,
  strategy: "clone",
  remoteUrl: URL,
  credential,
} as unknown as RunnerCommand;
const push: RunnerCommand = {
  name: "harden.git.push",
  cwd: "/vercel/.codeharden/work",
  url: URL,
  branch: "codeden/feature",
  credential,
};

/** A runner that records what it was sent and looks at the live policy while it "runs". */
function runner(e: Env, seen: { rules: number; hosts: string[] }[] = []) {
  return async (command: RunnerCommand) => {
    e.sent.push(command);
    const live = e.fake.proxy.live.get(e.name);
    const hosts =
      live && typeof live === "object" && !Array.isArray(live.allow)
        ? Object.entries(live.allow as Record<string, unknown[]>)
            .filter(([, rules]) => rules.length > 0)
            .map(([host]) => host)
        : [];
    seen.push({ rules: e.fake.proxy.rulesFor(e.name, "github.com").length, hosts });
    return { ok: true };
  };
}

/** Everything but the policy updates the SDK was given, the runner's commands, logs, notes. */
function outsideThePolicy(e: Env): string {
  return JSON.stringify([
    e.fake.calls.filter((c) => c.op !== "updatePolicy"),
    e.sent,
    e.logs,
    e.stops,
    [...e.fake.boxes.values()].map((b) => b.commands.size),
  ]);
}

describe("the GitHub token at the proxy, per operation", () => {
  it("a clone gets a placeholder; the rule lives only while it runs, only for github.com", async () => {
    const before = JSON.stringify(env.fake.proxy.live.get(env.name));
    const seen: { rules: number; hosts: string[] }[] = [];
    await env.broker.carry(env.record, clone, runner(env, seen));
    // While the clone ran: one rule, on github.com alone, matching the placeholder's credential.
    expect(seen).toEqual([{ rules: 1, hosts: ["github.com"] }]);
    const sent = env.sent[0] as { credential: { password: string; username: string } };
    expect(sent.credential.password).toMatch(HARDEN_PLACEHOLDER);
    const laid = env.fake.proxy.writes[0]?.policy as { allow: Record<string, unknown[]> };
    const rule = laid.allow["github.com"]?.[0] as {
      match: { headers: { value: { exact: string } }[]; path: { regex: string }; method: string[] };
      transform: { headers: Record<string, string> }[];
    };
    expect(rule.match.headers[0]?.value.exact).toBe(
      basicAuth("x-access-token", sent.credential.password),
    );
    expect(rule.match.method).toEqual(["GET", "POST"]);
    expect(new RegExp(rule.match.path.regex).test("/acme/app.git/git-upload-pack")).toBe(true);
    expect(new RegExp(rule.match.path.regex).test("/acme/app.git/git-receive-pack")).toBe(false);
    expect(new RegExp(rule.match.path.regex).test("/acme/other.git/info/refs")).toBe(false);
    expect(rule.transform[0]?.headers).toEqual({
      authorization: basicAuth("x-access-token", GITHUB_TOKEN),
      host: "github.com",
    });
    // Afterwards: the base policy exactly as before; written to the running session only.
    expect(JSON.stringify(env.fake.proxy.live.get(env.name))).toBe(before);
    expect(env.fake.proxy.writes.map((w) => w.save)).toEqual([false, false]);
    expect(JSON.stringify([...env.fake.proxy.saved.values()])).not.toContain(GITHUB_TOKEN);
    expect(env.lanes.busy({ backend: env.backend, name: env.name })).toBe(false);
  });

  it("a push's rule allows receive-pack, and its removal is checked by behaviour", async () => {
    let path = "";
    await env.broker.carry(env.record, push, async (command) => {
      env.sent.push(command);
      const rule = env.fake.proxy.rulesFor(env.name, "github.com")[0];
      path = (rule?.match.path as { regex: string } | undefined)?.regex ?? "";
      return { remote: "origin", branch: "codeden/feature" };
    });
    expect(new RegExp(path).test("/acme/app.git/git-receive-pack")).toBe(true);
    expect(new RegExp(path).test("/acme/app.git/git-upload-pack")).toBe(false);
    // The probe ran from inside the sandbox with the placeholder and got GitHub's 401.
    const probes = env.fake.calls.filter((c) => c.op === "runCommand" && c.args.includes('"-e"'));
    expect(probes).toHaveLength(1);
    expect(probes[0]?.args).toContain("info/refs?service=git-upload-pack");
  });

  it("the token and the keys reach only the policy updates, never the runner", async () => {
    await env.broker.carry(env.record, clone, runner(env));
    await env.broker.carry(env.record, push, runner(env));
    expect(env.sent).toHaveLength(2);
    expect(outsideThePolicy(env)).not.toContain(GITHUB_TOKEN);
    expect(outsideThePolicy(env)).not.toContain(VERCEL_TOKEN);
    expect(JSON.stringify(env.fake.calls.filter((c) => c.op === "updatePolicy"))).toContain(
      basicAuth("x-access-token", GITHUB_TOKEN),
    );
  });

  it("a removal that fails is tried again, and the operation still ends well", async () => {
    await env.broker.carry(env.record, clone, async (command) => {
      env.fake.proxy.failures = [{ applied: false }, { applied: false }];
      return runner(env)(command);
    });
    expect(env.fake.proxy.rulesFor(env.name, "github.com")).toEqual([]);
    expect(env.stops).toEqual([]);
  });

  it("a removal that can't be confirmed stops the sandbox and is reported", async () => {
    env.fake.proxy.blindProbes = true;
    await expect(env.broker.carry(env.record, clone, runner(env))).rejects.toMatchObject({
      code: "sandbox_policy_unconfirmed",
    });
    // Three writes and checks, then the stop: a rule that may still be live ends with its run.
    expect(
      env.fake.calls.filter((c) => c.op === "runCommand" && c.args.includes('"-e"')),
    ).toHaveLength(3);
    expect(env.stops).toHaveLength(1);
    expect(env.stops[0]).toMatch(/couldn't be confirmed removed/);
    expect((await env.driver.get(env.name))?.state).toBe("stopped");
    expect(outsideThePolicy(env)).not.toContain(GITHUB_TOKEN);
  });

  it("a rule whose update failed is treated as live: nothing is sent, and it is removed", async () => {
    // The session took the rule, then the update failed (Vercel's isn't atomic).
    env.fake.proxy.failures = [{ applied: true }];
    await expect(env.broker.carry(env.record, clone, runner(env))).rejects.toMatchObject({
      code: "sandbox_policy_failed",
    });
    expect(env.sent).toEqual([]);
    expect(env.fake.proxy.rulesFor(env.name, "github.com")).toEqual([]);
    expect(
      env.fake.calls.filter((c) => c.op === "runCommand" && c.args.includes('"-e"')),
    ).toHaveLength(1);
  });

  it("two operations on one sandbox never overlap", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let running = 0;
    let most = 0;
    const slow = async (command: RunnerCommand) => {
      running += 1;
      most = Math.max(most, running, env.fake.proxy.rulesFor(env.name, "github.com").length);
      if (env.sent.length === 0) await held;
      env.sent.push(command);
      running -= 1;
      return {};
    };
    const first = env.broker.carry(env.record, clone, slow);
    const second = env.broker.carry(env.record, push, slow);
    await new Promise((r) => setImmediate(r));
    // The second's rule isn't laid while the first runs.
    expect(env.fake.proxy.writes).toHaveLength(1);
    release();
    await Promise.all([first, second]);
    expect(most).toBe(1);
    expect(env.sent.map((c) => c.name)).toEqual(["workspace.prepare", "harden.git.push"]);
  });

  it("a backend that can't inject sends the command as it was", async () => {
    const vercelCaps = env.driver.capabilities.bind(env.driver);
    env.driver.capabilities = () => ({ ...vercelCaps(), credentialInjection: false });
    await env.broker.carry(env.record, clone, runner(env));
    expect((env.sent[0] as { credential: { password: string } }).credential.password).toBe(
      GITHUB_TOKEN,
    );
    expect(env.fake.proxy.writes).toEqual([]);
  });

  it("only GitHub's https URL of a repository is brokered", () => {
    expect(githubRepo("https://github.com/acme/app.git")).toEqual({ owner: "acme", repo: "app" });
    expect(githubRepo("https://github.com/acme/app")).toEqual({ owner: "acme", repo: "app" });
    expect(githubRepo("https://evil.example/acme/app.git")).toBeNull();
    expect(githubRepo("https://x:y@github.com/acme/app.git")).toBeNull();
    expect(githubRepo("https://github.com/acme/app.git?x=1")).toBeNull();
  });
});

describe("the runner hooks carry a brokered command", () => {
  it("a push passes the rule, then the broker, and its result comes back; nothing is sent twice", async () => {
    const hub = {};
    const order: string[] = [];
    registerSandboxRunnerHandlers(hub, {
      handshake: async () => undefined,
      push: async (_record, command) => {
        order.push("rule");
        return { ...push, credential: command.credential } as RunnerCommand;
      },
      brokered: async (_record, command, send) => {
        order.push("broker");
        return send(command);
      },
    });
    const hooks = hardenRunnerHooks(hub, env.record);
    const sentToRunner: RunnerCommand[] = [];
    const client = {
      request: async (command: RunnerCommand) => {
        // What upstream's request does: the hook first, then the link.
        const held = hooks?.command(command, client as never);
        if (held) return held;
        sentToRunner.push(command);
        return { remote: "origin", branch: "codeden/feature" };
      },
    };
    const result = await client.request({
      name: "git.push",
      cwd: "/w",
      credential,
    } as RunnerCommand);
    expect(result).toEqual({ remote: "origin", branch: "codeden/feature" });
    expect(order).toEqual(["rule", "broker"]);
    expect(sentToRunner.map((c) => c.name)).toEqual(["harden.git.push"]);
    // A command without a credential isn't held.
    expect(
      hooks?.command({ name: "runner.status" } as RunnerCommand, client as never),
    ).toBeUndefined();
    // The home runner gets no hooks.
    expect(hardenRunnerHooks(hub, { ...env.record, home: true })).toBeUndefined();
  });
});

describe("a provider's key at the proxy", () => {
  const target = (e: Env) => ({ backend: e.backend, name: e.name, base: e.network.base });
  const env2 = { CODEX_API_KEY: KEY, OPENAI_API_KEY: KEY };

  beforeEach(async () => {
    await env.signIn.set("codex", "api-key", KEY);
  });

  it("over the link by default: the key itself, and the base policy written", async () => {
    expect(await env.keys.prepare(target(env), "codex", env2)).toEqual(env2);
    expect(env.fake.proxy.rulesFor(env.name, "api.openai.com")).toEqual([]);
  });

  it("at the proxy: placeholders in the sandbox, the key only in its saved policy", async () => {
    env.signIn.setDelivery("codex", "proxy");
    const sent = await env.keys.prepare(target(env), "codex", env2);
    expect(sent?.CODEX_API_KEY).toMatch(HARDEN_PLACEHOLDER);
    expect(sent?.OPENAI_API_KEY).toBe(sent?.CODEX_API_KEY);
    expect(JSON.stringify(sent)).not.toContain(KEY);
    const [rule] = env.fake.proxy.rulesFor(env.name, "api.openai.com");
    expect(rule?.match.headers[0]?.value).toEqual({ exact: `Bearer ${sent?.CODEX_API_KEY}` });
    expect(rule?.transform[0]?.headers).toEqual({
      authorization: `Bearer ${KEY}`,
      host: "api.openai.com",
    });
    // Saved: the key is stored in the sandbox's policy at Vercel while the rule exists.
    expect(JSON.stringify(env.fake.proxy.saved.get(env.name))).toContain(KEY);
    // No other host got a rule.
    expect(env.fake.proxy.rulesFor(env.name, "github.com")).toEqual([]);
    expect(outsideThePolicy(env)).not.toContain(KEY);
  });

  it("switching back over the link removes the rules, live and saved, confirmed by behaviour", async () => {
    env.signIn.setDelivery("codex", "proxy");
    await env.keys.prepare(target(env), "codex", env2);
    env.signIn.setDelivery("codex", "link");
    expect(await env.keys.prepare(target(env), "codex", env2)).toEqual(env2);
    expect(env.fake.proxy.rulesFor(env.name, "api.openai.com")).toEqual([]);
    expect(JSON.stringify(env.fake.proxy.saved.get(env.name))).not.toContain(KEY);
    const probe = env.fake.calls.filter((c) => c.op === "runCommand" && c.args.includes('"-e"'));
    expect(probe).toHaveLength(1);
    expect(probe[0]?.args).toContain("api.openai.com/v1/models");
  });

  it("a key whose removal can't be confirmed stops the sandbox", async () => {
    env.signIn.setDelivery("codex", "proxy");
    await env.keys.prepare(target(env), "codex", env2);
    env.fake.proxy.blindProbes = true;
    await expect(env.keys.drop(target(env))).rejects.toMatchObject({
      code: "sandbox_policy_unconfirmed",
    });
    expect(env.stops).toHaveLength(1);
    expect((await env.driver.get(env.name))?.state).toBe("stopped");
  });

  it("a subscription token is never injected", async () => {
    await env.signIn.set("claude", "subscription-token", "sk-ant-oat01-FAKE-subscription-token");
    env.signIn.setDelivery("claude", "proxy");
    const token = { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-FAKE-subscription-token" };
    expect(await env.keys.prepare(target(env), "claude", token)).toEqual(token);
    expect(env.fake.proxy.rulesFor(env.name, "api.anthropic.com")).toEqual([]);
  });
});

describe("live policy changes", () => {
  const deps = (e: Env) => ({
    sandboxes: e.sandboxes,
    session: () => session,
    project: () => project,
  });

  it("an edited host list reaches a running sandbox and a stopped one's saved policy", async () => {
    env.network.base = restrictedNetwork({
      providerHosts: ["api.openai.com"],
      extraHosts: ["docs.example.com"],
    });
    const applied = await applyNetworkChange(deps(env), {
      backends: new Set(["vercel-sandbox"]),
      projects: new Set(),
    });
    expect(applied).toEqual({ running: 1, stopped: 0, failed: [] });
    const live = env.fake.proxy.live.get(env.name) as { allow: string[] };
    expect(live.allow).toContain("docs.example.com");
    expect((env.fake.proxy.saved.get(env.name) as { allow: string[] }).allow).toContain(
      "docs.example.com",
    );
    // Stopped: only its saved policy changes, and it isn't woken.
    await env.driver.stop(env.name);
    env.network.base = { mode: "open" };
    expect(
      await applyNetworkChange(deps(env), {
        backends: new Set(["vercel-sandbox"]),
        projects: new Set(),
      }),
    ).toEqual({
      running: 0,
      stopped: 1,
      failed: [],
    });
    expect(env.fake.proxy.saved.get(env.name)).toBe("allow-all");
    expect(env.fake.calls.some((c) => c.op === "resume")).toBe(false);
  });

  it("a narrower list that can't be applied stops the sandbox; a wider one doesn't", async () => {
    env.network.base = restrictedNetwork({ providerHosts: [], extraHosts: ["more.example.com"] });
    env.fake.proxy.failures = [{ applied: false }, { applied: false }, { applied: false }];
    const wider = await applyNetworkChange(deps(env), {
      backends: new Set(),
      projects: new Set(["proj-1"]),
    });
    // The first write since start: what was there isn't known here, so it counts as stricter.
    expect(wider.failed[0]?.stopped).toBe(true);
    expect((await env.driver.get(env.name))?.state).toBe("stopped");
  });

  it("after a write the server knows, a wider list that fails is reported, not stopped", async () => {
    await applyNetworkChange(deps(env), {
      backends: new Set(["vercel-sandbox"]),
      projects: new Set(),
    });
    env.network.base = { mode: "open" };
    env.fake.proxy.failures = [{ applied: false }, { applied: false }, { applied: false }];
    const applied = await applyNetworkChange(deps(env), {
      backends: new Set(["vercel-sandbox"]),
      projects: new Set(),
    });
    expect(applied.failed).toEqual([expect.objectContaining({ name: env.name, stopped: false })]);
    expect((await env.driver.get(env.name))?.state).toBe("running");
  });
});

describe("the runner log view", () => {
  const read = (e: Env) =>
    readRunnerLog(
      {
        sandboxes: e.sandboxes,
        known: async () => [KEY],
        after: (_ms, end) => setImmediate(end),
        now: () => 0,
      },
      "vercel-sandbox",
      e.name,
    );

  it("shows the runner's own output with secrets redacted, bounded", async () => {
    env.fake.runnerOutput = [
      "runner: started",
      `provider env OPENAI_API_KEY=${KEY}`,
      "Authorization: Bearer ghp_FAKEabcdefghijklmnopqrstuvwxyz0123",
      ...Array.from({ length: 450 }, (_, i) => `line ${i}`),
    ];
    await env.driver.start(env.name, [
      "codeden-runner",
      "--home",
      "/vercel/.codeharden",
      "--backend",
      "vercel-sandbox",
      "--fake",
      "--no-builtin",
    ]);
    const log = await read(env);
    expect(JSON.stringify(log)).not.toContain(KEY);
    expect(JSON.stringify(log)).not.toContain("ghp_FAKEabcdefghijklmnopqrstuvwxyz0123");
    expect(log.lines).toHaveLength(400);
    expect(log.truncated).toBe(true);
    expect(log.lines.at(-1)).toBe("line 449");
  });

  it("redacts a secret in what it keeps", async () => {
    env.fake.runnerOutput = ["runner: started", `key ${KEY} here`];
    await env.driver.start(env.name, [
      "codeden-runner",
      "--home",
      "/vercel/.codeharden",
      "--backend",
      "vercel-sandbox",
      "--fake",
      "--no-builtin",
    ]);
    const log = await read(env);
    expect(log.lines).toEqual(["runner: started", "key [redacted] here"]);
    expect(log.redacted).toBe(1);
  });

  it("a stopped sandbox isn't woken for it", async () => {
    await env.driver.stop(env.name);
    await expect(read(env)).rejects.toMatchObject({ code: "sandbox_stopped" });
    expect(env.fake.calls.some((c) => c.op === "resume")).toBe(false);
  });
});
