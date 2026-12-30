/**
 * The live check of Vercel Sandbox (`docs/codeharden-cloud-sandboxes.md` §13, phase C7). Not part
 * of `pnpm test`: it bills a few cents to a real Vercel team. It needs the Vercel CLI signed in, a
 * throwaway project of that team, and a built CLI bundle (`pnpm build`). From the repository root:
 *
 *   node --import tsx apps/server/scripts/harden-vercel-check.ts --scope <team> --project <project> [--out <file>]
 *
 * It takes a 12-hour OIDC token for the project through the CLI (`vercel link`, `vercel env pull`
 * into a 0700 folder, read once, deleted), starts a server with the Fake provider in an isolated
 * home with that token in memory only, and goes through the product's own path: test connection,
 * the runner snapshot, a Fake session in a sandbox (a tiny public repository, no GitHub token),
 * the link's round trip and throughput, a terminal, the browser, the network policy, a stop and
 * the wake time, a forced run cap, the sweep, Delete with and without unpushed work, the usage
 * Vercel reports against the ledger, and a search for the token everywhere. Whatever happens,
 * everything it made is deleted at the end and what is left is listed. It never prints the token.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  defaultCloudBackendSettings,
  SendMessageRequest,
  StartSessionRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import { startServer } from "../src";
import { installId } from "../src/execution/docker/backend";
import { SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { vercelSdkClients } from "../src/harden/sandboxes/drivers/vercel/sdk";
import { vercelDriverSeam } from "../src/harden/sandboxes/drivers/vercel/seam";
import { hardenLifecycleOf } from "../src/harden/sandboxes/hooks";
import { hardenSandboxRoutes } from "../src/harden/sandboxes/routes";
import { errorResponse } from "../src/routes/validate";
import type { Exec } from "../src/services/exec";
import { runTool } from "../src/services/exec";
import { MemorySecretStore } from "../src/services/secrets";
import {
  cleanUp,
  recordingClients,
  runIn,
  shortLivedCredential,
  vercel,
} from "./harden-vercel-check-lib";

const { values } = parseArgs({
  options: {
    scope: { type: "string" },
    project: { type: "string" },
    repo: { type: "string", default: "https://github.com/octocat/Hello-World.git" },
    out: { type: "string", default: join(tmpdir(), "codeharden-vercel-check.json") },
  },
});
if (!values.scope || !values.project) {
  console.error("usage: harden-vercel-check.ts --scope <team> --project <project> [--out <file>]");
  process.exit(2);
}
const scope = values.scope;
const project = values.project;
const VERCEL = "vercel-sandbox" as const;
const MIN = 60_000;

const results: Record<string, unknown> = {};
const serverLog: string[] = [];
const calls: string[] = [];
const secrets: string[] = [];
const scrub = (text: string) => secrets.reduce((t, s) => t.split(s).join("***"), text);
const say = (line: string) => console.log(scrub(line));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(done: () => boolean | Promise<boolean>, ms: number, what: string) {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}
async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const at = Date.now();
  say(`▶ ${name}`);
  try {
    const value = await fn();
    say(`  ✓ ${name} (${Date.now() - at} ms)`);
    return value;
  } catch (error) {
    const message = scrub(error instanceof Error ? error.message : String(error));
    results[`${name}:error`] = message;
    say(`  ✗ ${name}: ${message}`);
    return undefined;
  }
}

/** git for real; gh is "missing", so the user's GitHub sign-in is never used. */
const tools: Exec = (command, args, opts) =>
  command === "git"
    ? runTool(command, args, opts)
    : Promise.resolve({
        code: null,
        stdout: "",
        stderr: "",
        notFound: true,
        timedOut: false,
        path: null,
      });

const home = mkdtempSync(join(tmpdir(), "codeharden-vercel-check-home-"));
// The clean-up exists before anything else is made (review of C7, M3): a failure while taking
// the token, starting the server or installing the SDK still removes the folders and the server.
let dispose: () => void = () => undefined;
let early: { close(): Promise<void> } | null = null;
const cleanUpEarly = async () => {
  await early?.close().catch(() => undefined);
  dispose();
  rmSync(home, { recursive: true, force: true });
};
/** `work`, or the early clean-up and the error. */
async function orCleanUp<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    await cleanUpEarly();
    throw error;
  }
}
results.whoami = await orCleanUp(() => vercel(["whoami", "--scope", scope]));
results.scope = scope;
// It removes its own folder when it fails.
const taken = await orCleanUp(() => shortLivedCredential(scope, project));
const credential = taken.credential;
dispose = taken.dispose;
secrets.push(credential.token);
const real = vercelSdkClients({
  depsDir: join(home, "deps"),
  onProgress: (l) => say(`  sdk: ${l}`),
});
Object.assign(vercelDriverSeam, { load: true, clients: recordingClients(real, calls) });

const server = await orCleanUp(() =>
  startServer({
    port: 0,
    dataDir: home,
    token: "f".repeat(64),
    runner: false,
    enableFakeProvider: true,
    secrets: new MemorySecretStore(),
    checkSetupOnStart: false,
    userHome: home,
    exec: tools,
    github: { sync: false },
    gitBroker: {
      cloneUrl: async () => values.repo ?? null,
      credentialFor: async () => undefined,
      credentialForProject: async () => undefined,
    },
    log: (message) => serverLog.push(message),
  }),
);
early = server;
const app = new Hono()
  .onError((e, c) => errorResponse(e, c))
  .route("/", hardenSandboxRoutes(server.services));
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(
    path,
    {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const services = server.services;
const lifecycle = hardenLifecycleOf(services.sandboxes);
if (lifecycle) lifecycle.manual = true;
const settings = (over: Record<string, unknown> = {}) =>
  call("PUT", "/settings", {
    defaultBackend: "local",
    backends: {
      [VERCEL]: {
        ...defaultCloudBackendSettings(true),
        region: "iad1",
        sizeId: "1vcpu",
        concurrency: 3,
        monthlyCapUsd: 3,
        ...over,
      },
    },
    projects: {},
  });
const client = await orCleanUp(() => real(credential));

try {
  await step("credentials and settings", async () => {
    for (const [key, value] of [
      ["harden.vercel.token", credential.token],
      ["harden.vercel.team-id", credential.teamId],
      ["harden.vercel.project-id", credential.projectId],
    ]) {
      const res = await call("PUT", `/settings/credentials/${key}`, { value });
      if (res.status !== 200) throw new Error(`${key}: ${res.status}`);
    }
    if ((await settings()).status !== 200) throw new Error("settings refused");
  });

  await step("test connection", async () => {
    const res = await call("POST", "/test", { backend: VERCEL });
    results.test = {
      state: res.body.state,
      detail: res.body.status.detail,
      reason: res.body.status.reason,
    };
    if (res.body.state !== "available") throw new Error(res.body.status.reason);
  });

  await step("runner snapshot", async () => {
    const at = Date.now();
    await call("POST", "/prepare", { backend: VERCEL });
    let status = (await call("GET", `/prepare?backend=${VERCEL}`)).body;
    while (status.state === "running") {
      await sleep(3000);
      status = (await call("GET", `/prepare?backend=${VERCEL}`)).body;
    }
    const info = (await call("GET", "/settings")).body.backends.find(
      (b: { backend: string }) => b.backend === VERCEL,
    );
    results.prepare = {
      ms: Date.now() - at,
      state: status.state,
      error: status.error,
      lines: status.lines,
      snapshot: info?.snapshots?.[0] ?? null,
    };
    if (status.state !== "done") throw new Error(status.error ?? "not done");
  });

  const work = join(home, "project");
  execFileSync("git", ["clone", "--depth", "1", "--", values.repo ?? "", work], {
    stdio: "ignore",
  });
  const { project: made } = await services.projects.create({
    source: { type: "local", path: work },
  });
  results.project = { kind: made.kind };

  const id = await step("a Fake session in a sandbox", async () => {
    const at = Date.now();
    const started = await services.sessions.start(
      StartSessionRequest.parse({
        projectId: made.id,
        provider: "fake",
        hardenPlacement: VERCEL,
        input: { text: "hello from the check", attachments: [] },
      }),
    );
    if (started.status !== "started") throw new Error(`not started: ${started.status}`);
    await services.sessions.launching.get(started.sessionId);
    await until(
      () => services.sessionRepo.get(started.sessionId).status === "idle",
      10 * MIN,
      "first turn",
    );
    results.start = { ms: Date.now() - at };
    return started.sessionId;
  });
  if (!id) throw new Error("no session: the rest needs one");
  const record = () =>
    server.runners.list().find((r) => r.sessionId === id && r.state !== "deleted");
  const name = record()?.sandboxRef ?? "";
  const runner = () => server.runners.client(record()?.id ?? "");
  const cwd = services.sessionRepo.get(id).cwd;
  results.session = {
    cwd,
    created: calls.find((c) => c.startsWith("create") && c.includes(name))?.slice(0, 2000),
  };

  await step("link round trip and throughput", async () => {
    const link = runner();
    if (!link) throw new Error("no link");
    const rtts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const at = Date.now();
      await link.request({ name: "runner.status" }, 60_000);
      rtts.push(Date.now() - at);
    }
    rtts.sort((a, b) => a - b);
    const at = Date.now();
    await Promise.all(
      Array.from({ length: 1000 }, () => link.request({ name: "runner.status" }, 300_000)),
    );
    const burst = Date.now() - at;
    await runIn(client, name, `head -c 4194304 /dev/urandom > '${cwd}/big.bin'`);
    const readAt = Date.now();
    const read = await link.request(
      { name: "fs.read", root: cwd, path: "big.bin", length: 4 * 1024 * 1024 },
      300_000,
    );
    const readMs = Date.now() - readAt;
    results.link = {
      rttMs: { min: rtts[0], median: rtts[10], p90: rtts[18], max: rtts[19] },
      burst1000Ms: burst,
      framesPerSecond: Math.round(2000 / (burst / 1000)),
      read4MiB: {
        ms: readMs,
        bytes: Buffer.from((read as { data: string }).data, "base64").length,
      },
      logsLive: rtts[10] !== undefined && rtts[10] < 10_000,
    };
  });

  await step("terminal", async () => {
    const link = runner();
    await link?.request(
      { name: "pty.open", ptyId: "check-pty", cwd, cols: 80, rows: 24, sessionId: id },
      60_000,
    );
    await link?.request(
      { name: "pty.input", ptyId: "check-pty", data: "echo terminal-ok\n" },
      60_000,
    );
    await link?.request({ name: "pty.close", ptyId: "check-pty" }, 60_000);
    results.terminal = "opened, typed in and closed";
  });

  await step("browser", async () => {
    const at = Date.now();
    const link = runner();
    await link?.request({ name: "browser.open", sessionId: id, url: "about:blank" }, 180_000);
    await link?.request({ name: "browser.close", sessionId: id }, 60_000);
    results.browser = { ms: Date.now() - at, chrome: "launched" };
  });

  await step("network policy", async () => {
    const probe = (url: string) =>
      runIn(
        client,
        name,
        `node -e "fetch('${url}',{signal:AbortSignal.timeout(8000)}).then(r=>console.log('ALLOWED',r.status)).catch(e=>console.log('REFUSED',String(e.cause?.code??e.cause??e.message)))"`,
      );
    results.network = {
      unlisted: (await probe("https://example.com/")).trim(),
      listed: (await probe("https://registry.npmjs.org/")).trim(),
      github: (await probe("https://api.github.com/")).trim(),
    };
  });

  await step("what the sandbox holds", async () => {
    results.tools = (
      await runIn(
        client,
        name,
        "node --version; git --version; google-chrome --version; claude --version; codex --version; opencode --version; whoami",
      )
    ).trim();
    const env = await runIn(client, name, "env");
    const files = await runIn(
      client,
      name,
      "find /vercel/.codeharden -type f -size -2048k -exec cat {} + 2>/dev/null | head -c 30000000",
    );
    const list = await runIn(
      client,
      name,
      "ls /opt/codeharden /opt/codeharden/dist | head -80; ls -la /usr/local/bin | head -40; cat /usr/local/bin/codeden-runner",
    );
    results.sandboxHolds = {
      envVars: env.split("\n").filter(Boolean).length,
      homeBytes: files.length,
      fileList: list.slice(0, 4000),
    };
    results.tokenInSandbox = [env, files, list].some((t) => t.includes(credential.token));
  });

  await step("stop, then the wake time", async () => {
    const runnerId = runner()?.status.runnerId;
    const starts = () =>
      calls.filter((c) => c.startsWith("runCommand") && c.includes('"codeden-runner"')).length;
    const before = starts();
    await call("POST", `/sandboxes/${name}/stop`, { backend: VERCEL });
    await until(async () => (await client.get(name))?.status === "stopped", 5 * MIN, "stopped");
    const at = Date.now();
    await services.sessions.send(id, SendMessageRequest.parse({ input: { text: "wake up" } }));
    const woke = Date.now() - at;
    await until(
      () => services.sessionRepo.get(id).status === "idle",
      10 * MIN,
      "turn after the wake",
    );
    const ready = Date.now() - at;
    const kept = await runIn(
      client,
      name,
      `test -f '${cwd}/README' && echo CLONE_KEPT; test -f '${cwd}/big.bin' && echo FILE_KEPT`,
    );
    results.wake = {
      messageToWokenMs: woke,
      messageToTurnDoneMs: ready,
      runnerRestarted: starts() === before + 1,
      sameJournal: runner()?.status.runnerId === runnerId,
      kept: kept.trim(),
    };
  });

  await step("forced run cap", async () => {
    await settings({ runCapMinutes: 5 });
    const at = Date.now();
    await lifecycle?.tick();
    const notes = services.sessionRepo
      .rootItems(services.sessionRepo.get(id), ["notice"])
      .map((i) =>
        i.kind === "notice" ? String((i.data as { event?: string } | undefined)?.event) : "",
      );
    results.runCap = { ms: Date.now() - at, rolledOver: notes.includes("rolled_over") };
    await settings({ runCapMinutes: null });
  });

  await step("the sweep", async () => {
    const backend = await services.sandboxes.cloud.backend(VERCEL);
    const image = (results.prepare as { snapshot?: { image: string } })?.snapshot?.image ?? "";
    const orphan = await backend?.driver.create({
      recordId: "orphan-check",
      sessionId: "00000000-0000-4000-8000-000000000000",
      projectId: "check",
      image,
      size: { id: "1vcpu", vcpus: 1, memoryMb: 2048, label: "1 vCPU" },
      region: "iad1",
      labels: { [SANDBOX_LABELS.install]: installId(home) },
    });
    if (!lifecycle || !orphan) throw new Error("no lifecycle");
    lifecycle.now = () => Date.now() + 11 * MIN;
    const swept = await lifecycle.sweep();
    lifecycle.now = () => Date.now();
    results.sweep = {
      stopped: swept.includes(orphan.name),
      state: (await client.get(orphan.name))?.status,
    };
    await backend?.driver.remove(orphan.name);
  });

  await step("usage reported against the ledger", async () => {
    const backend = await services.sandboxes.cloud.backend(VERCEL);
    const runs = (await backend?.driver.runs(name)) ?? [];
    await lifecycle?.tick();
    // The ledger books by day in the usage settings' timezone (this machine's by default).
    const day = new Date().toLocaleDateString("en-CA");
    const report = (await call("GET", `/compute?from=${day}&to=${day}`)).body;
    // Vercel's reported usage at the iad1 Pro rates: 1 vCPU, 2 GB.
    const cpuMs = runs.reduce((n, r) => n + (r.usage.activeCpuMs ?? 0), 0);
    const wallMs = runs.reduce((n, r) => n + (r.usage.wallMs ?? 0), 0);
    const fromReported = (cpuMs / 3_600_000) * 0.128 + 2 * (wallMs / 3_600_000) * 0.0212;
    results.usage = {
      vercelRuns: runs,
      reported: { activeCpuMs: cpuMs, wallMs, usdAtPrices: Math.round(fromReported * 1e6) / 1e6 },
      ledgerUsd: report?.totalUsd ?? null,
      ledgerSessions: report?.bySession ?? null,
    };
  });

  await step("Delete with and without unpushed work", async () => {
    await runIn(client, name, `echo change >> '${cwd}/README'`).catch(() => "");
    const kept = (
      await call("POST", `/sandboxes/${name}/delete`, { backend: VERCEL, force: false })
    ).body;
    const forced = (
      await call("POST", `/sandboxes/${name}/delete`, { backend: VERCEL, force: true })
    ).body;
    const image = (results.prepare as { snapshot?: { image: string } })?.snapshot?.image ?? "";
    results.delete = {
      withoutForce: kept?.status,
      withForce: forced?.status,
      gone: (await client.get(name)) === null,
      runnerSnapshotKept: (await client.snapshot(image))?.status ?? "gone",
    };
  });

  await step("the token in logs, files and calls", async () => {
    const homeFiles = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        if (entry === "node_modules") return [];
        const stat = statSync(path);
        if (stat.isDirectory()) return homeFiles(path);
        return stat.size < 50_000_000 ? [readFileSync(path).toString("latin1")] : [];
      });
    results.tokenFound = {
      sdkCalls: calls.some((c) => c.includes(credential.token)),
      serverLog: serverLog.some((l) => l.includes(credential.token)),
      homeFiles: homeFiles(home).some((t) => t.includes(credential.token)),
      sandbox: results.tokenInSandbox,
    };
  });
} finally {
  await server.close().catch(() => undefined);
  let recorded: string[] = [];
  try {
    const file = JSON.parse(readFileSync(join(home, "harden-sandboxes.json"), "utf8"));
    recorded = (file.snapshots?.[VERCEL] ?? []).map((s: { image: string }) => s.image);
  } catch {
    // no snapshot recorded
  }
  results.cleanedUp = await cleanUp(client, installId(home), recorded, say);
  const left = [
    ...(await client.list({ key: "codeharden.install", value: installId(home) }).catch(() => [])),
    ...(await client.list({ key: "codeharden.builder", value: installId(home) }).catch(() => [])),
  ];
  results.leftAfterCleanUp = left.map((s) => `${s.name} (${s.status})`);
  dispose();
  rmSync(home, { recursive: true, force: true });
  writeFileSync(values.out ?? "", `${scrub(JSON.stringify(results, null, 2))}\n`, { mode: 0o600 });
  say(scrub(JSON.stringify(results, null, 2)));
}
