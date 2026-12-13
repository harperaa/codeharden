import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeProvider, ProviderRegistry } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunnerCore } from "../src/commands";
import { applyInstallScripts, INSTALL_SCRIPT_ENV } from "../src/harden/install-scripts";
import {
  executeHardenSandbox,
  hardenSessionOptions,
  registerHardenSandbox,
} from "../src/harden/sandbox";
import { SessionHost } from "../src/session-host";

/**
 * Install scripts in a sandbox (review fixes 2): a repository's own settings file beats the
 * user-level files the runner writes, so the runner also sets the variables that beat every
 * settings file (F2, probe P3), and a sandbox's runner starts with scripts off until the server's
 * setting says otherwise (F6). Real offline installs of a `file:` dependency whose `postinstall`
 * leaves a marker; npm always, pnpm when it is on PATH. Yarn and Bun aren't installed here.
 */

let dir: string;
let user: string;
let dep: string;
let app: string;
let marker: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-install-scripts-"));
  user = join(dir, "user");
  dep = join(dir, "dep");
  app = join(dir, "app");
  marker = join(dir, "postinstall-ran");
  for (const path of [user, dep, app]) mkdirSync(path, { recursive: true });
  writeFileSync(
    join(dep, "package.json"),
    JSON.stringify({
      name: "fixture-dep",
      version: "1.0.0",
      scripts: {
        postinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(JSON.stringify(marker)).slice(1, -1)},'x')"`,
      },
    }),
  );
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({
      name: "app",
      version: "1.0.0",
      private: true,
      dependencies: { "fixture-dep": "file:../dep" },
    }),
  );
  // The repository's own settings turn scripts back on, for npm and pnpm alike.
  writeFileSync(join(app, ".npmrc"), "ignore-scripts=false\n");
  writeFileSync(join(app, "pnpm-workspace.yaml"), "dangerouslyAllowAllBuilds: true\n");
  applyInstallScripts(user, false);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** This process's environment without npm's, pnpm's and Yarn's own, in the sandbox user's home. */
function installEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: user, USERPROFILE: user };
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(npm_|pnpm_|yarn_)/i.test(name) || name === "HOME" || name === "USERPROFILE") continue;
    env[name] = value;
  }
  return { ...env, npm_config_store_dir: join(dir, "store"), ...extra };
}

function install(tool: "npm" | "pnpm", extra: Record<string, string>): boolean {
  rmSync(join(app, "node_modules"), { recursive: true, force: true });
  rmSync(marker, { force: true });
  const args =
    tool === "npm" ? ["install", "--offline", "--no-audit", "--no-fund"] : ["install", "--offline"];
  execFileSync(process.platform === "win32" ? `${tool}.cmd` : tool, args, {
    cwd: app,
    env: installEnv(extra),
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  return existsSync(marker);
}

function onPath(tool: string): boolean {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore", shell: process.platform === "win32" });
    return true;
  } catch {
    return false;
  }
}

describe("a repository's own settings against the runner's (F2)", () => {
  it("npm: the variables beat the project's .npmrc, which beats the user's file (P3)", () => {
    expect(install("npm", {})).toBe(true);
    expect(install("npm", { ...INSTALL_SCRIPT_ENV })).toBe(false);
  }, 120_000);

  it.skipIf(!onPath("pnpm"))(
    "pnpm: the variables beat the project's .npmrc and pnpm-workspace.yaml allow-all",
    () => {
      expect(install("pnpm", {})).toBe(true);
      expect(install("pnpm", { ...INSTALL_SCRIPT_ENV })).toBe(false);
    },
    120_000,
  );
});

describe("a sandbox's runner starts with install scripts off (F6)", () => {
  const coreOf = () => {
    const host = new SessionHost(new ProviderRegistry([new FakeProvider()]), () => {});
    return { host, home: dir, backend: "fake-sandbox" } as unknown as RunnerCore;
  };
  const sessionEnv = (core: RunnerCore) =>
    hardenSessionOptions(core.host, "fake", { cwd: dir } as never).env ?? {};
  const saved = { ...process.env };
  afterEach(() => {
    for (const name of Object.keys(INSTALL_SCRIPT_ENV)) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it("before any setting arrives, and only a delivered allow turns them on", async () => {
    const fresh = join(dir, "fresh-user");
    const core = coreOf();
    registerHardenSandbox(core, { hardenUserHome: fresh, hardenProcessEnv: true });
    // Nothing delivered yet: the files, the process's variables and the sessions' are all off.
    expect(existsSync(join(fresh, ".npmrc"))).toBe(true);
    expect(process.env.npm_config_ignore_scripts).toBe("true");
    expect(sessionEnv(core)).toMatchObject(INSTALL_SCRIPT_ENV);
    await executeHardenSandbox(core, { name: "harden.installScripts", allow: true });
    expect(process.env.npm_config_ignore_scripts).toBeUndefined();
    expect(process.env.pnpm_config_ignore_scripts).toBeUndefined();
    expect(sessionEnv(core)).not.toHaveProperty("npm_config_ignore_scripts");
    await executeHardenSandbox(core, { name: "harden.installScripts", allow: false });
    expect(process.env.YARN_ENABLE_SCRIPTS).toBe("false");
    expect(sessionEnv(core)).toMatchObject(INSTALL_SCRIPT_ENV);
  });

  it("never in another process's runner, nor on this computer", () => {
    const inProcess = coreOf();
    registerHardenSandbox(inProcess, { hardenUserHome: join(dir, "in-process") });
    expect(process.env.npm_config_ignore_scripts).toBe(saved.npm_config_ignore_scripts);
    // Its provider sessions still get them.
    expect(sessionEnv(inProcess)).toMatchObject(INSTALL_SCRIPT_ENV);
    const local = coreOf();
    registerHardenSandbox(local, {});
    expect(sessionEnv(local)).not.toHaveProperty("npm_config_ignore_scripts");
  });
});
