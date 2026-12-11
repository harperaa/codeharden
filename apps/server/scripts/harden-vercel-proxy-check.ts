/**
 * The live check of credentials at Vercel's proxy (`docs/codeharden-cloud-sandboxes.md` §13,
 * phase C8). Not part of `pnpm test`: it bills a few cents to a real Vercel team. It needs the
 * Vercel CLI signed in and a throwaway project of that team. From the repository root:
 *
 *   node --import tsx apps/server/scripts/harden-vercel-proxy-check.ts --scope <team> --project <project> [--out <file>]
 *
 * FAKE values only: every "secret" here is an obviously fake string, every placeholder random. No
 * GitHub token, provider key or subscription token is used. It takes a 12-hour OIDC token for the
 * project the way C7's check does (read in this process, its file deleted at once), makes ONE
 * sandbox of the smallest size from the runner's base image, installs the pinned agent CLIs, and
 * through the product's own driver (`setPolicy`, `probe`) checks: (a) a header rule swaps a
 * placeholder on an allowed echo host; (b) not for another host, another value, or after removal;
 * (c) whether the injected value can be read back through the API; (d) which runtimes trust the
 * per-sandbox CA; (e) how long an update takes to apply and to be removed; (f) that a whole-policy
 * replace keeps the allow-list. Whatever happens, the sandbox is deleted and what is left listed.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  HARDEN_SANDBOX_BASE_HOSTS,
  VERCEL_RUNNER_BASE_IMAGE,
  VERCEL_RUNNER_PINS,
} from "@codeden/contracts";
import type { CloudProxyPolicy, CloudProxyRule } from "../src/harden/sandboxes/driver";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import type { VercelClient } from "../src/harden/sandboxes/drivers/vercel/port";
import { vercelSdkClients } from "../src/harden/sandboxes/drivers/vercel/sdk";
import { cleanUp, runIn, shortLivedCredential, vercel } from "./harden-vercel-check-lib";

const { values } = parseArgs({
  options: {
    scope: { type: "string" },
    project: { type: "string" },
    out: { type: "string", default: join(tmpdir(), "codeharden-vercel-proxy-check.json") },
  },
});
if (!values.scope || !values.project) {
  console.error("usage: harden-vercel-proxy-check.ts --scope <team> --project <project>");
  process.exit(2);
}
const scope = values.scope;
const project = values.project;

const results: Record<string, unknown> = {};
const secrets: string[] = [];
const scrub = (text: string) => secrets.reduce((t, s) => t.split(s).join("***"), text);
const say = (line: string) => console.log(scrub(line));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = () => randomBytes(5).toString("hex");
const b64 = (text: string) => Buffer.from(text).toString("base64");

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

// Obviously fake values: none of them is a credential of anything.
const FAKE = `FAKE-SECRET-${rand()}`;
const FAKE_GH = `FAKE-GITHUB-TOKEN-${rand()}`;
const FAKE_ANTHROPIC = `sk-ant-FAKE-${rand()}`;
const FAKE_OPENAI = `sk-FAKE-${rand()}`;
const PH = `ch-ph-${rand()}${rand()}`;
const PH_GIT = `ch-ph-${rand()}${rand()}`;
const PH_ANTHROPIC = `ch-ph-${rand()}${rand()}`;
const PH_OPENAI = `ch-ph-${rand()}${rand()}`;
const ECHO = "httpbin.org";
const OTHER = "www.httpbin.org";
const PROVIDERS = ["api.anthropic.com", "api.openai.com"];
const RESTRICTED = {
  mode: "restricted" as const,
  hosts: [...new Set([...HARDEN_SANDBOX_BASE_HOSTS, ECHO, OTHER, ...PROVIDERS])].sort(),
};

const echoRule: CloudProxyRule = {
  host: ECHO,
  header: "x-check-key",
  equals: PH,
  set: { "x-check-key": FAKE, host: ECHO },
};
/** The shape the product's GitHub rule has, on the echo host: Basic auth, a path, two methods. */
const gitShapeRule: CloudProxyRule = {
  host: ECHO,
  header: "authorization",
  equals: `Basic ${b64(`x-access-token:${PH_GIT}`)}`,
  path: "^/anything/o/r\\.git/(info/refs|git-upload-pack)$",
  methods: ["GET", "POST"],
  set: { authorization: `Basic ${b64(`x-access-token:${FAKE_GH}`)}`, host: ECHO },
};
const githubRule: CloudProxyRule = {
  host: "github.com",
  header: "authorization",
  equals: `Basic ${b64(`x-access-token:${PH_GIT}`)}`,
  path: "^/octocat/Hello-World\\.git/(info/refs|git-upload-pack)$",
  methods: ["GET", "POST"],
  set: { authorization: `Basic ${b64(`x-access-token:${FAKE_GH}`)}`, host: "github.com" },
};
/** Anthropic's header on the echo host, for a CLI pointed at it. */
const echoKeyRule: CloudProxyRule = {
  host: ECHO,
  header: "x-api-key",
  equals: PH,
  set: { "x-api-key": FAKE, host: ECHO },
};
const anthropicRule: CloudProxyRule = {
  host: "api.anthropic.com",
  header: "x-api-key",
  equals: PH_ANTHROPIC,
  set: { "x-api-key": FAKE_ANTHROPIC, host: "api.anthropic.com" },
};
const openaiRule: CloudProxyRule = {
  host: "api.openai.com",
  header: "authorization",
  equals: `Bearer ${PH_OPENAI}`,
  set: { authorization: `Bearer ${FAKE_OPENAI}`, host: "api.openai.com" },
};

const home = mkdtempSync(join(tmpdir(), "codeharden-vercel-proxy-check-"));
const checkId = `proxycheck-${rand()}`;
const name = `ch-${checkId}`;
results.scope = "the owner's Vercel team";
// The clean-up exists before the token is taken (review of C7, M3): `shortLivedCredential`
// removes its own folder when it fails, and the home goes with it; the SDK is installed, and
// the sandbox made, only inside the `try` whose `finally` deletes them.
let taken: ReturnType<typeof shortLivedCredential>;
try {
  taken = shortLivedCredential(scope, project);
} catch (error) {
  rmSync(home, { recursive: true, force: true });
  throw error;
}
const { credential, dispose } = taken;
secrets.push(credential.token);
const clients = vercelSdkClients({
  depsDir: join(home, "deps"),
  onProgress: (l) => say(`  sdk: ${l}`),
});
const keys: Record<string, string> = {
  "harden.vercel.token": credential.token,
  "harden.vercel.team-id": credential.teamId,
  "harden.vercel.project-id": credential.projectId,
};
const driver = new VercelSandboxDriver({
  root: join(home, "vercel"),
  env: { secret: async (key) => keys[key] ?? null },
  installId: checkId,
  clients,
  snapshots: () => ({ list: () => [], set: () => undefined }),
  log: (line) => say(`  driver: ${line}`),
});
let client: VercelClient | null = null;

const sh = (script: string, opts?: { sudo?: boolean; timeoutMs?: number }) =>
  runIn(client as VercelClient, name, script, opts);
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const curl = (url: string, ...headers: string[]) =>
  sh(
    `curl -sS --max-time 20 ${headers.map((h) => `-H ${q(h)}`).join(" ")} ${q(url)} 2>&1 || echo curl-exit:$?`,
  );
const policy = (rules: CloudProxyRule[], network: CloudProxyPolicy["network"] = RESTRICTED) => ({
  network,
  rules,
});

/** Poll `probe` until `want(output)`, up to `ms`; how long it took, or null. */
async function until(probe: () => Promise<string>, want: (o: string) => boolean, ms = 60_000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (want(await probe())) return Date.now() - start;
    await sleep(500);
  }
  return null;
}
const echoed = (header = `x-check-key: ${PH}`) => curl(`https://${ECHO}/headers`, header);
const refused = async (host: string) => {
  const out = await sh(
    `curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://${host}/ 2>&1; echo " exit:$?"`,
  );
  return out.trim();
};

try {
  client = await clients(credential);
  await step("create one sandbox (1 vCPU, open network for the installs)", async () => {
    await (client as VercelClient).create({
      name,
      source: { type: "image", image: VERCEL_RUNNER_BASE_IMAGE },
      vcpus: 1,
      region: null,
      timeoutMs: 25 * 60_000,
      networkPolicy: "allow-all",
      tags: { "codeharden.install": checkId },
      persistent: false,
    });
    for (let i = 0; i < 60; i++) {
      if ((await driver.get(name))?.state === "running") return;
      await sleep(1000);
    }
    throw new Error("not running");
  });
  results.tools = await step("tools in the image", () =>
    sh(
      "for t in curl git node npm; do printf '%s: ' $t; command -v $t || echo missing; done; git --version; node --version",
    ),
  );
  results.caEnv = await step("CA variables a command gets", () =>
    sh(
      "for v in NODE_USE_SYSTEM_CA NODE_EXTRA_CA_CERTS SSL_CERT_FILE CURL_CA_BUNDLE GIT_SSL_CAINFO REQUESTS_CA_BUNDLE NPM_CONFIG_CAFILE; do printf '%s=%s\\n' $v \"$(printenv $v)\"; done; ls -l /usr/local/share/ca-certificates/ /etc/pki/ca-trust/source/anchors/ 2>&1 | head -8",
    ),
  );
  results.install = await step("install the pinned agent CLIs", async () =>
    (
      await sh(
        `npm install -g --no-audit --no-fund --loglevel=error ${Object.values(VERCEL_RUNNER_PINS).join(" ")} 2>&1 | tail -3; claude --version; codex --version; opencode --version; ls -l $(command -v claude) $(command -v codex) $(command -v opencode)`,
        { sudo: true, timeoutMs: 600_000 },
      )
    ).slice(-1500),
  );

  // (e) and (f): the base allow-list, replaced whole.
  results.e_baseApplyMs = await step("apply the restricted base policy (save)", async () => {
    const at = Date.now();
    await driver.setPolicy(name, policy([]), { save: true });
    return Date.now() - at;
  });
  results.f_before = await step("(f) before: an unlisted host and a listed one", async () => ({
    unlisted: await refused("example.com"),
    listed: await refused("registry.npmjs.org"),
    echoNoRule: (await echoed()).includes(PH) ? "placeholder passed unchanged" : "unexpected",
  }));

  // (a) the swap, and (e) how long it takes to apply.
  results.a = await step("(a) a header rule swaps the placeholder on the echo host", async () => {
    const at = Date.now();
    await driver.setPolicy(name, policy([echoRule, gitShapeRule]), { save: false });
    const callMs = Date.now() - at;
    const visibleMs = await until(echoed, (o) => o.includes(FAKE));
    const out = await echoed();
    return {
      updateCallMs: callMs,
      swappedAfterMs: visibleMs === null ? null : callMs + visibleMs,
      swapped: out.includes(FAKE) && !out.includes(PH),
      hostSeen: /"Host":\s*"([^"]+)"/.exec(out)?.[1] ?? null,
    };
  });
  results.a_shape = await step(
    "(a) the GitHub rule's shape (Basic auth, path, method)",
    async () => {
      const auth = `Authorization: Basic ${b64(`x-access-token:${PH_GIT}`)}`;
      const swapped = (out: string) => out.includes(b64(`x-access-token:${FAKE_GH}`));
      const base = `https://${ECHO}/anything/o/r.git`;
      return {
        infoRefsGet: swapped(await curl(`${base}/info/refs?service=git-upload-pack`, auth)),
        uploadPackPost: swapped(
          await sh(`curl -sS --max-time 20 -X POST -H ${q(auth)} ${q(`${base}/git-upload-pack`)}`),
        ),
        otherRepoPath: swapped(await curl(`https://${ECHO}/anything/o/other.git/info/refs`, auth)),
        putMethod: swapped(
          await sh(`curl -sS --max-time 20 -X PUT -H ${q(auth)} ${q(`${base}/git-upload-pack`)}`),
        ),
        receivePackPath: swapped(await curl(`${base}/git-receive-pack`, auth)),
      };
    },
  );
  results.b = await step("(b) no swap for another host or another value", async () => ({
    otherHost: (await curl(`https://${OTHER}/headers`, `x-check-key: ${PH}`)).includes(FAKE),
    otherValue: (await echoed(`x-check-key: ${PH}-x`)).includes(FAKE),
    headerNameCase: (await echoed(`X-Check-Key: ${PH}`)).includes(FAKE),
    frontedHost: /"Host":\s*"([^"]+)"/.exec(
      await curl(`https://${ECHO}/headers`, `x-check-key: ${PH}`, `Host: ${OTHER}`),
    )?.[1],
  }));
  results.f_during = await step(
    "(f) during: the allow-list holds with rules laid over it",
    async () => ({
      unlisted: await refused("example.com"),
      listed: await refused("registry.npmjs.org"),
    }),
  );

  // (d) runtimes through a TLS connection the proxy terminates (hosts with a rule).
  await step("rules on github.com and the provider APIs too", () =>
    driver.setPolicy(name, policy([echoRule, echoKeyRule, githubRule, anthropicRule, openaiRule]), {
      save: false,
    }),
  );
  await sleep(3000);
  results.d = await step("(d) which runtimes trust the per-sandbox CA", async () => {
    const node = (env: string) =>
      sh(
        `${env} node -e "fetch('https://${ECHO}/headers',{headers:{'x-check-key':'${PH}'}}).then(r=>r.text()).then(t=>console.log(t.includes('${FAKE}')?'swapped':'not swapped')).catch(e=>console.log('error:'+(e.cause&&e.cause.code||e)))"`,
      );
    return {
      curl: (await echoed()).includes(FAKE),
      curlNoCaVars: (
        await sh(
          `env -u CURL_CA_BUNDLE -u SSL_CERT_FILE curl -sS --max-time 20 -H ${q(`x-check-key: ${PH}`)} https://${ECHO}/headers 2>&1`,
        )
      ).includes(FAKE),
      nodeAsStarted: (await node("")).trim(),
      nodeWithoutCaVars: (await node("env -u NODE_USE_SYSTEM_CA -u NODE_EXTRA_CA_CERTS")).trim(),
      nodeSystemCaOnly: (await node("env -u NODE_EXTRA_CA_CERTS NODE_USE_SYSTEM_CA=1")).trim(),
      nodeExtraCaOnly: (await node("env -u NODE_USE_SYSTEM_CA")).trim(),
      gitLsRemote: (
        await sh("git ls-remote https://github.com/octocat/Hello-World.git HEAD 2>&1 | tail -2")
      ).trim(),
      gitWithoutCaVar: (
        await sh(
          "env -u GIT_SSL_CAINFO -u SSL_CERT_FILE git ls-remote https://github.com/octocat/Hello-World.git HEAD 2>&1 | tail -2",
        )
      ).trim(),
      productProbeGithub: await driver.probe(name, {
        url: "https://github.com/octocat/Hello-World.git/info/refs?service=git-upload-pack",
        headers: { authorization: `Basic ${b64(`x-access-token:${PH_GIT}`)}` },
      }),
      productProbeEcho: await driver.probe(name, {
        url: `https://${ECHO}/status/418`,
        headers: { "x-check-key": PH },
      }),
    };
  });
  const cli = (script: string) =>
    sh(`cd /tmp && timeout 120 ${script} 2>&1 | tail -c 1200; echo " exit:$?"`, {
      timeoutMs: 180_000,
    });
  const quiet =
    "DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1";
  results.d_cli = await step("(d) the agent CLIs, with a fake key through a rule", async () => ({
    claude: await cli(`env ${quiet} ANTHROPIC_API_KEY=${PH_ANTHROPIC} claude -p hi --max-turns 1`),
    claudeWithoutCaVars: await cli(
      `env -u NODE_USE_SYSTEM_CA -u NODE_EXTRA_CA_CERTS ${quiet} ANTHROPIC_API_KEY=${PH_ANTHROPIC} claude -p hi --max-turns 1`,
    ),
    codex: await cli(
      `env CODEX_API_KEY=${PH_OPENAI} OPENAI_API_KEY=${PH_OPENAI} codex exec --skip-git-repo-check hi`,
    ),
    // A model this OpenCode lists (its error named them in the second run).
    opencode: await cli(
      `env ANTHROPIC_API_KEY=${PH_ANTHROPIC} OPENCODE_DISABLE_AUTOUPDATE=1 opencode run -m anthropic/claude-sonnet-5-5 hi`,
    ),
    opencodeLogs: await cli(
      `env ANTHROPIC_API_KEY=${PH_ANTHROPIC} OPENCODE_DISABLE_AUTOUPDATE=1 opencode run --print-logs --log-level DEBUG -m anthropic/claude-sonnet-5-5 hi 2>&1 | grep -iE 'cert|tls|x-api-key|authentication|401|status' | head -12`,
    ),
    opencodeTrustBroken: await cli(
      `env -u NODE_USE_SYSTEM_CA -u NODE_EXTRA_CA_CERTS SSL_CERT_FILE=/tmp/none.pem SSL_CERT_DIR=/tmp/none OPENAI_API_KEY=${PH_OPENAI} OPENCODE_DISABLE_AUTOUPDATE=1 opencode run -m openai/gpt-5 hi`,
    ),
    opencodeOpenai: await cli(
      `env OPENAI_API_KEY=${PH_OPENAI} OPENCODE_DISABLE_AUTOUPDATE=1 opencode run -m openai/gpt-5 hi`,
    ),
    // Controls: what a TLS failure and an unreachable API look like to each CLI.
    claudeTrustBroken: await cli(
      `env -u NODE_USE_SYSTEM_CA -u NODE_EXTRA_CA_CERTS SSL_CERT_FILE=/tmp/none.pem SSL_CERT_DIR=/tmp/none ${quiet} ANTHROPIC_API_KEY=${PH_ANTHROPIC} claude -p hi --max-turns 1`,
    ),
    codexTrustBroken: await cli(
      `env SSL_CERT_FILE=/tmp/none.pem SSL_CERT_DIR=/tmp/none CODEX_API_KEY=${PH_OPENAI} OPENAI_API_KEY=${PH_OPENAI} codex exec --skip-git-repo-check hi 2>&1 | tail -3`,
    ),
  }));
  results.d_cli_blocked = await step("(d) control: the APIs not allowed at all", async () => {
    const hosts = RESTRICTED.hosts.filter((h) => !PROVIDERS.includes(h));
    await driver.setPolicy(name, policy([echoRule], { mode: "restricted", hosts }), {
      save: false,
    });
    await sleep(2000);
    const out = {
      claude: await cli(
        `env ${quiet} ANTHROPIC_API_KEY=${PH_ANTHROPIC} claude -p hi --max-turns 1`,
      ),
      codex: await cli(
        `env CODEX_API_KEY=${PH_OPENAI} codex exec --skip-git-repo-check hi 2>&1 | tail -2`,
      ),
    };
    await driver.setPolicy(name, policy([echoRule, githubRule, anthropicRule, openaiRule]), {
      save: false,
    });
    await sleep(2000);
    return out;
  });
  results.b_fronted = await step("(b) a fronted Host header on a rule's host", async () =>
    (await curl(`https://${ECHO}/headers`, `x-check-key: ${PH}`, `Host: ${OTHER}`)).slice(0, 600),
  );

  // (c) can the injected value be read back through the API?
  results.c = await step("(c) read the policy back through the API", async () => {
    await driver.setPolicy(name, policy([echoRule]), { save: true });
    const q2 = `teamId=${encodeURIComponent(credential.teamId)}&projectId=${encodeURIComponent(credential.projectId)}`;
    const get = async (path: string) => {
      const res = await fetch(`https://api.vercel.com${path}?${q2}`, {
        headers: { authorization: `Bearer ${credential.token}` },
      });
      return { status: res.status, text: await res.text() };
    };
    const box = await get(`/v2/sandboxes/${encodeURIComponent(name)}`);
    const parsed = JSON.parse(box.text) as {
      session?: { id?: string };
      sandbox?: { currentSessionId?: string };
    };
    const sessionId = parsed.session?.id ?? parsed.sandbox?.currentSessionId ?? null;
    const session = sessionId ? await get(`/v2/sandboxes/sessions/${sessionId}`) : null;
    const look = (text: string) => ({
      value: text.includes(FAKE),
      placeholder: text.includes(PH),
      headerName: text.includes("x-check-key"),
      redactedMark: /redacted/i.test(text),
    });
    return {
      sandbox: { status: box.status, ...look(box.text) },
      session: session ? { status: session.status, ...look(session.text) } : null,
    };
  });

  // (b) after removal, and (e) how long removal takes.
  results.b_removed = await step("(b)(e) remove every rule; the swap stops", async () => {
    const at = Date.now();
    await driver.setPolicy(name, policy([]), { save: true });
    const callMs = Date.now() - at;
    const goneMs = await until(echoed, (o) => o.includes(PH) && !o.includes(FAKE));
    return {
      updateCallMs: callMs,
      notSwappedAfterMs: goneMs === null ? null : callMs + goneMs,
      swappedNow: (await echoed()).includes(FAKE),
      probeGithubAfter: await driver.probe(name, {
        url: "https://github.com/octocat/Hello-World.git/info/refs?service=git-upload-pack",
        headers: { authorization: `Basic ${b64(`x-access-token:${PH_GIT}`)}` },
      }),
    };
  });
  results.f_after = await step("(f) after: the allow-list as before", async () => ({
    unlisted: await refused("example.com"),
    listed: await refused("registry.npmjs.org"),
  }));
  results.open = await step("an open network with a rule over it", async () => {
    await driver.setPolicy(name, policy([echoRule], { mode: "open" }), { save: false });
    await until(echoed, (o) => o.includes(FAKE), 30_000);
    return {
      swapped: (await echoed()).includes(FAKE),
      unlistedReachable: await refused("example.com"),
    };
  });
} finally {
  await step("clean up", async () => {
    if (client) {
      results.deleted = await cleanUp(client, checkId, [], say);
      results.leftAfter = (await client.list({ key: "codeharden.install", value: checkId })).map(
        (s) => s.name,
      );
    }
  });
  dispose();
  rmSync(home, { recursive: true, force: true });
  results.cliProjectsAfter = await step(
    "projects of the team named like the check's",
    async () =>
      vercel(["project", "ls", "--scope", scope])
        .split("\n")
        .filter((l) => l.includes(project)).length,
  );
  writeFileSync(values.out, `${scrub(JSON.stringify(results, null, 2))}\n`, { mode: 0o600 });
  say(`results: ${values.out}`);
}
