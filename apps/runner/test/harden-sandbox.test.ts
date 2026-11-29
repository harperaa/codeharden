import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HARDEN_INSTALL_SCRIPTS_HINT,
  HARDEN_RESTRICTED_NETWORK_NOTICE,
  RunnerCommandResults,
  SETUP_TAIL_LIMIT,
  type SessionOptions,
} from "@codeden/contracts";
import { agentEnv, FakeProvider, ProviderRegistry, type ProviderSession } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunnerCore } from "../src/commands";
import { parseGitConfig } from "../src/harden/checks";
import { applyInstallScripts, INSTALL_SCRIPT_SETTINGS } from "../src/harden/install-scripts";
import { hardenMainOptions } from "../src/harden/main-options";
import {
  executeHardenSandbox,
  hardenSetupHint,
  registerHardenSandbox,
} from "../src/harden/sandbox";
import { childEnv } from "../src/process/env";
import { SessionHost } from "../src/session-host";

/**
 * A sandbox's runner in phase C6 (design §9.2, §9.6): provider credentials held in memory and
 * given only to that provider's sessions, the install-script settings written once per file,
 * the setup failure's hint, and the clone's git configuration read for the push rule. Values
 * are obviously fake.
 */

const KEY = "fake-c6-runner-key-9a8b7c6d-NOT-A-REAL-KEY";

class RecordingProvider extends FakeProvider {
  opened: SessionOptions[] = [];
  override async openSession(opts: SessionOptions): Promise<ProviderSession> {
    this.opened.push(opts);
    return super.openSession(opts);
  }
}

let dir: string;
let host: SessionHost;
let provider: RecordingProvider;
let core: RunnerCore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-sandbox-"));
  provider = new RecordingProvider();
  host = new SessionHost(new ProviderRegistry([provider]), () => {});
  core = { host, home: dir, backend: "fake-sandbox" } as unknown as RunnerCore;
  registerHardenSandbox(core, { hardenUserHome: join(dir, "user") });
});
afterEach(async () => {
  await host.closeAll();
  rmSync(dir, { recursive: true, force: true });
});

const open = (sessionId: string, providerId = "fake") =>
  host.start({
    name: "session.start",
    sessionId,
    providerId,
    options: {
      sessionId,
      role: "agent",
      cwd: dir,
      autonomy: "auto",
      mcpServers: [],
      additionalDirectories: [],
      planMode: false,
    },
    checkpoints: false,
  });

describe("harden.credentials", () => {
  it("gives a provider's sessions its own credential, in their environment only", async () => {
    const result = await executeHardenSandbox(core, {
      name: "harden.credentials",
      providers: { fake: { FAKE_KEYED_API_KEY: KEY } },
    });
    expect(RunnerCommandResults["harden.credentials"].parse(result)).toEqual({
      providers: ["fake"],
    });
    await open("s1");
    expect(provider.opened[0]?.env).toMatchObject({ FAKE_KEYED_API_KEY: KEY });
    // Never the runner's own environment, so never a terminal's, a setup command's or a dev
    // preview's (each is `agentEnv`/`childEnv` over `process.env`).
    expect(Object.values(process.env)).not.toContain(KEY);
    expect(JSON.stringify(childEnv({ TERM: "xterm-256color" }))).not.toContain(KEY);
    expect(JSON.stringify(agentEnv())).not.toContain(KEY);
    // Nothing on disk.
    expect(JSON.stringify(readTree(dir))).not.toContain(KEY);
  });

  it("gives another provider's sessions nothing, and a new list replaces the old", async () => {
    await executeHardenSandbox(core, {
      name: "harden.credentials",
      providers: { codex: { CODEX_API_KEY: KEY } },
    });
    await open("s1");
    expect(JSON.stringify(provider.opened[0]?.env)).not.toContain(KEY);
    await executeHardenSandbox(core, {
      name: "harden.credentials",
      providers: { fake: { FAKE_KEYED_API_KEY: KEY } },
    });
    await executeHardenSandbox(core, { name: "harden.credentials", providers: {} });
    await open("s2");
    expect(JSON.stringify(provider.opened[1]?.env)).not.toContain(KEY);
  });
});

describe("harden.network (C7)", () => {
  it("adds the restricted-network notice to each session's system prompt once, until it's lifted", async () => {
    const result = await executeHardenSandbox(core, {
      name: "harden.network",
      notice: HARDEN_RESTRICTED_NETWORK_NOTICE,
    });
    expect(RunnerCommandResults["harden.network"].parse(result)).toEqual({ restricted: true });
    await open("s1");
    expect(provider.opened[0]?.systemPrompt).toBe(HARDEN_RESTRICTED_NETWORK_NOTICE);
    await executeHardenSandbox(core, { name: "harden.network", notice: null });
    await open("s2");
    expect(provider.opened[1]?.systemPrompt).toBeUndefined();
  });
});

describe("harden.installScripts", () => {
  it("writes one line per settings file, however often it runs, and takes it out again", async () => {
    const user = join(dir, "user");
    for (let i = 0; i < 2; i++) {
      await executeHardenSandbox(core, { name: "harden.installScripts", allow: false });
    }
    for (const { file, line } of INSTALL_SCRIPT_SETTINGS) {
      const text = readFileSync(join(user, file), "utf8");
      expect(text.split("\n").filter((l) => l.trim() === line)).toHaveLength(1);
    }
    expect(applyInstallScripts(user, false)).toEqual([]);
    // A line the person had is kept; ours is taken out when scripts may run.
    writeFileSync(
      join(user, ".npmrc"),
      "registry=https://registry.npmjs.org/\nignore-scripts=true\n",
    );
    await executeHardenSandbox(core, { name: "harden.installScripts", allow: true });
    expect(readFileSync(join(user, ".npmrc"), "utf8")).toBe(
      "registry=https://registry.npmjs.org/\n",
    );
    expect(readFileSync(join(user, ".yarnrc.yml"), "utf8")).not.toContain("enableScripts");
  });

  it("is skipped by a runner with no sandbox user's home: one on this computer", async () => {
    const local = { host: new SessionHost(new ProviderRegistry([]), () => {}) } as RunnerCore;
    registerHardenSandbox(local, hardenMainOptions("local"));
    expect(hardenMainOptions("local")).toEqual({});
    expect(
      await executeHardenSandbox(local, { name: "harden.installScripts", allow: false }),
    ).toEqual({
      changed: [],
      skipped: true,
    });
  });

  it("stops a dependency's postinstall but not `npm run` scripts", () => {
    const user = join(dir, "npm-user");
    mkdirSync(user, { recursive: true });
    applyInstallScripts(user, false);
    const dep = join(dir, "dep");
    const app = join(dir, "app");
    mkdirSync(dep, { recursive: true });
    mkdirSync(app, { recursive: true });
    writeFileSync(
      join(dep, "package.json"),
      JSON.stringify({
        name: "fixture-dep",
        version: "1.0.0",
        scripts: {
          postinstall: "node -e \"require('fs').writeFileSync('../postinstall-ran','x')\"",
        },
      }),
    );
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({
        name: "fixture-app",
        version: "1.0.0",
        dependencies: { "fixture-dep": "file:../dep" },
        scripts: { build: "node -e \"require('fs').writeFileSync('build-ran','x')\"" },
      }),
    );
    // The sandbox user's home is all npm is told: the test runner's own npm settings are dropped.
    const env: NodeJS.ProcessEnv = { HOME: user, USERPROFILE: user };
    for (const [name, value] of Object.entries(process.env)) {
      if (!/^npm_/i.test(name) && name !== "HOME" && name !== "USERPROFILE") env[name] = value;
    }
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    execFileSync(npm, ["install", "--offline", "--no-audit", "--no-fund"], {
      cwd: app,
      env,
      stdio: "ignore",
      shell: process.platform === "win32",
    });
    expect(existsSync(join(dir, "postinstall-ran"))).toBe(false);
    expect(existsSync(join(app, "node_modules", "fixture-dep", "package.json"))).toBe(true);
    execFileSync(npm, ["run", "build"], {
      cwd: app,
      env,
      stdio: "ignore",
      shell: process.platform === "win32",
    });
    expect(existsSync(join(app, "build-ran"))).toBe(true);
    // The control: with the settings taken out again, the same install runs the postinstall.
    applyInstallScripts(user, true);
    rmSync(join(app, "node_modules"), { recursive: true, force: true });
    execFileSync(npm, ["install", "--offline", "--no-audit", "--no-fund"], {
      cwd: app,
      env,
      stdio: "ignore",
      shell: process.platform === "win32",
    });
    expect(existsSync(join(dir, "postinstall-ran"))).toBe(true);
  }, 120_000);
});

describe("the setup failure's hint", () => {
  const prepared = (tail: string) =>
    Promise.resolve({
      cwd: dir,
      branch: "b",
      created: true,
      setup: [{ command: "pnpm install", exitCode: 1, ok: false, outputTail: tail }],
    });

  it("says a skipped install script may be why, only while scripts are off", async () => {
    // A sandbox's runner starts with them off; the server's setting turns them on.
    expect((await hardenSetupHint(core, prepared("gyp ERR!"))).setup?.[0]?.outputTail).toContain(
      HARDEN_INSTALL_SCRIPTS_HINT,
    );
    await executeHardenSandbox(core, { name: "harden.installScripts", allow: true });
    expect((await hardenSetupHint(core, prepared("gyp ERR!"))).setup?.[0]?.outputTail).toBe(
      "gyp ERR!",
    );
    await executeHardenSandbox(core, { name: "harden.installScripts", allow: false });
    const long = "x".repeat(SETUP_TAIL_LIMIT);
    const tail = (await hardenSetupHint(core, prepared(long))).setup?.[0]?.outputTail ?? "";
    expect(tail.endsWith(HARDEN_INSTALL_SCRIPTS_HINT)).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(SETUP_TAIL_LIMIT);
  });
});

describe("harden.git.inspect", () => {
  it("reads every scope of a clone's git configuration and its hooks", async () => {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "url.https://x.example/.insteadOf", "https://github.com/"], {
      cwd: repo,
    });
    writeFileSync(join(repo, ".git", "hooks", "pre-push"), "#!/bin/sh\n");
    const result = await executeHardenSandbox(core, { name: "harden.git.inspect", cwd: repo });
    const parsed = RunnerCommandResults["harden.git.inspect"].parse(result);
    expect(parsed.config).toContainEqual({
      scope: "local",
      key: "url.https://x.example/.insteadof",
      value: "https://github.com/",
    });
    expect(parsed.hooks).toContain("pre-push");
    expect(parsed.hooks.some((h) => h.endsWith(".sample"))).toBe(false);
    expect(parsed.truncated).toBe(false);
    expect(parseGitConfig("local\0core.bare\nfalse\0global\0core.flag\0")).toEqual({
      config: [
        { scope: "local", key: "core.bare", value: "false" },
        { scope: "global", key: "core.flag", value: "" },
      ],
      truncated: false,
    });
    // A listing that stops part way, or a value cut short, is marked incomplete.
    expect(parseGitConfig("local\0core.bare\nfalse\0global").truncated).toBe(true);
    expect(parseGitConfig(`local\0core.x\n${"v".repeat(5000)}\0`).truncated).toBe(true);
  });

  it("marks a configuration padded past the limit as truncated (P2)", async () => {
    const repo = join(dir, "padded");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const pad = Array.from({ length: 4001 }, (_, i) => `\tpad${i} = x`).join("\n");
    const config = join(repo, ".git", "config");
    writeFileSync(
      config,
      `${readFileSync(config, "utf8")}[alias]\n${pad}\n[remote "origin"]\n\tpushurl = https://github.com/other/repo.git\n`,
    );
    const result = await executeHardenSandbox(core, { name: "harden.git.inspect", cwd: repo });
    const parsed = RunnerCommandResults["harden.git.inspect"].parse(result);
    expect(parsed.config.some((e) => e.key === "remote.origin.pushurl")).toBe(false);
    expect(parsed.truncated).toBe(true);
  });

  it("with a branch, says the commit it points at (F2), or null for none", async () => {
    const repo = join(dir, "repo-commit");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { cwd: repo, encoding: "utf8" },
      ).trim();
    git("init", "-q", "-b", "codeden/s1");
    git("commit", "-q", "--allow-empty", "-m", "work");
    const inspect = async (branch: string) =>
      RunnerCommandResults["harden.git.inspect"].parse(
        await executeHardenSandbox(core, { name: "harden.git.inspect", cwd: repo, branch }),
      );
    expect((await inspect("codeden/s1")).commit).toBe(git("rev-parse", "HEAD"));
    expect((await inspect("codeden/none")).commit).toBeNull();
  });
});

/** Every file's text under `root`. */
function readTree(root: string): string[] {
  const out: string[] = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else {
      out.push(readFileSync(path, "utf8"));
    }
  };
  walk(root);
  return out;
}
