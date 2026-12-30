/**
 * A Mac app carries and starts only its own architecture: what the afterPack hook removes and
 * refuses, when the installer check starts the Intel app, and which build an Intel copy on an
 * Apple silicon Mac updates to.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MacUpdater } from "electron-updater";
import { afterEach, describe, expect, it } from "vitest";
import { binaryTargets, checkMacArch, pruneMacModules } from "../scripts/harden-mac-arch.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tmp(): string {
  const root = mkdtempSync(join(tmpdir(), "codeharden-mac-arch-"));
  roots.push(root);
  return root;
}

function write(file: string, data: string | Buffer): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}

const X64 = 0x01000007;
const ARM64 = 0x0100000c;

function thin(cpu: number): Buffer {
  const data = Buffer.alloc(32);
  data.writeUInt32BE(0xcffaedfe, 0);
  data.writeUInt32LE(cpu, 4);
  return data;
}

function universal(...cpus: number[]): Buffer {
  const data = Buffer.alloc(8 + cpus.length * 20);
  data.writeUInt32BE(0xcafebabe, 0);
  data.writeUInt32BE(cpus.length, 4);
  for (const [i, cpu] of cpus.entries()) data.writeUInt32BE(cpu, 8 + i * 20);
  return data;
}

function windows(): Buffer {
  const data = Buffer.alloc(0x84);
  data.write("MZ", 0, "latin1");
  data.writeUInt32LE(0x80, 0x3c);
  data.write("PE\0\0", 0x80, "latin1");
  return data;
}

/** A packed app with every native file node-pty and the keychain module can bring. */
function packedApp(): { app: string; modules: string } {
  const app = join(tmp(), "CodeHarden.app");
  const modules = join(app, "Contents", "Resources", "app", "node_modules");
  for (const [name, cpu] of [
    ["arm64", ARM64],
    ["x64", X64],
  ] as const) {
    write(join(modules, "node-pty", "prebuilds", `darwin-${name}`, "pty.node"), thin(cpu));
    write(join(modules, "node-pty", "prebuilds", `darwin-${name}`, "spawn-helper"), thin(cpu));
    write(join(modules, "node-pty", "prebuilds", `win32-${name}`, "pty.node"), windows());
    write(join(modules, "@napi-rs", `keyring-darwin-${name}`, "keyring.node"), thin(cpu));
  }
  write(join(modules, "@napi-rs", "keyring", "index.js"), "module.exports = {};");
  return { app, modules };
}

describe("native files in a packed Mac app", () => {
  it.each([
    ["arm64", ARM64],
    ["x64", X64],
  ] as const)("the %s app keeps only its own", (arch, cpu) => {
    const { app, modules } = packedApp();
    write(join(app, "Contents", "MacOS", "CodeHarden"), thin(cpu));
    expect(() => checkMacArch(app, arch)).toThrow(/another system or architecture/);
    pruneMacModules(modules, arch);
    expect(readdirSync(join(modules, "node-pty", "prebuilds"))).toEqual([`darwin-${arch}`]);
    expect(readdirSync(join(modules, "@napi-rs")).sort()).toEqual([
      "keyring",
      `keyring-darwin-${arch}`,
    ]);
    expect(() => checkMacArch(app, arch)).not.toThrow();
  });

  it("refuses an app whose node-pty has no files for its architecture", () => {
    const { modules } = packedApp();
    rmSync(join(modules, "node-pty", "prebuilds", "darwin-arm64"), { recursive: true });
    expect(() => pruneMacModules(modules, "arm64")).toThrow(/no darwin-arm64 files/);
    // Nothing was removed before it noticed.
    expect(existsSync(join(modules, "node-pty", "prebuilds", "darwin-x64"))).toBe(true);
  });

  it("names a program for another architecture anywhere in the app", () => {
    const app = join(tmp(), "CodeHarden.app");
    write(join(app, "Contents", "MacOS", "CodeHarden"), thin(ARM64));
    // No executable bit and no known extension: only the content says what it is.
    write(join(app, "Contents", "Resources", "tool.dat"), thin(X64));
    expect(() => checkMacArch(app, "arm64")).toThrow(/Resources.tool\.dat \(darwin-x64\)/);
  });

  it("reads what a file is for from its content", () => {
    const dir = tmp();
    const targets = (data: string | Buffer) => binaryTargets(write(join(dir, "file"), data));
    expect(targets(universal(X64, ARM64))).toEqual(["darwin-x64", "darwin-arm64"]);
    expect(targets(windows())).toEqual(["windows"]);
    expect(targets(Buffer.from("7f454c4602010100", "hex"))).toEqual(["linux"]);
    // A Java class file (version 52), text that starts like a Windows program, short files.
    expect(targets(Buffer.from("cafebabe000000340000000000", "hex"))).toEqual([]);
    expect(targets(`MZ${" is only text".repeat(20)}`)).toEqual([]);
    expect(targets("")).toEqual([]);
  });

  it("accepts a universal file only when it includes the app's architecture", () => {
    const app = join(tmp(), "CodeHarden.app");
    write(join(app, "lib.dylib"), universal(X64, ARM64));
    expect(() => checkMacArch(app, "arm64")).not.toThrow();
    write(join(app, "lib.dylib"), universal(X64, 7));
    expect(() => checkMacArch(app, "arm64")).toThrow(/lib\.dylib/);
  });
});

/**
 * can_run of check-mac-signature.sh with stub `sysctl`, `uname` and `arch`: `rosetta` lines
 * mean an Intel program was started.
 */
function canRun(
  program: string,
  machine: { appleSilicon: boolean; uname: string },
  env: Record<string, string> = {},
): { runs: boolean; startedIntel: boolean } {
  const dir = tmp();
  const stub = (name: string, body: string) =>
    chmodSync(write(join(dir, name), `#!/bin/sh\n${body}\n`), 0o755);
  stub("sysctl", machine.appleSilicon ? "echo 1" : "exit 1");
  stub("uname", `echo ${machine.uname}`);
  stub("arch", `echo started > "${dir}/started"`);
  const source = readFileSync(
    join(import.meta.dirname, "..", "scripts", "check-mac-signature.sh"),
    "utf8",
  );
  const part = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end + to.length);
  };
  const script = [
    "set -euo pipefail",
    part('rosetta_launch="', 'host="$(host_arch)"'),
    part("can_run() {", "\n}"),
    `if can_run ${program}; then echo yes; else echo no; fi`,
  ].join("\n");
  const run = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: { PATH: `${dir}:/usr/bin:/bin`, ...env },
  });
  expect(run.stderr).toBe("");
  return { runs: run.stdout.trim() === "yes", startedIntel: existsSync(join(dir, "started")) };
}

describe.skipIf(process.platform === "win32")(
  "starting the Intel app in the installer check",
  () => {
    const appleSilicon = { appleSilicon: true, uname: "arm64" };
    const no = { runs: false, startedIntel: false };
    const throughRosetta = { runs: true, startedIntel: true };

    it("never starts an Intel program on an Apple silicon Mac by default", () => {
      expect(canRun("x86_64", appleSilicon)).toEqual(no);
      // A shell that runs in Rosetta itself is told the machine is an Intel one.
      expect(canRun("x86_64", { appleSilicon: true, uname: "x86_64" })).toEqual(no);
      expect(canRun("x86_64", appleSilicon, { CI: "true" })).toEqual(no);
      expect(canRun("arm64", appleSilicon)).toEqual({ runs: true, startedIntel: false });
    });

    it("does in GitHub Actions and on request, and Actions can turn it off", () => {
      expect(canRun("x86_64", appleSilicon, { GITHUB_ACTIONS: "true" })).toEqual(throughRosetta);
      expect(canRun("x86_64", appleSilicon, { ROSETTA_LAUNCH: "1" })).toEqual(throughRosetta);
      const off = { GITHUB_ACTIONS: "true", ROSETTA_LAUNCH: "0" };
      expect(canRun("x86_64", appleSilicon, off)).toEqual(no);
    });

    it("starts the Intel app natively on an Intel Mac, and never the arm64 one", () => {
      const intel = { appleSilicon: false, uname: "x86_64" };
      expect(canRun("x86_64", intel)).toEqual({ runs: true, startedIntel: false });
      expect(canRun("arm64", intel, { ROSETTA_LAUNCH: "1" })).toEqual(no);
    });
  },
);

describe.skipIf(process.platform === "win32")("the installer check's cleanup", () => {
  it("ends a process started through the resolved path when TMPDIR ends in a slash", async () => {
    const source = readFileSync(
      join(import.meta.dirname, "..", "scripts", "check-mac-signature.sh"),
      "utf8",
    );
    const cleanup = source.match(/^cleanup\(\) \{\n[\s\S]*?\n\}$/m)?.[0];
    expect(cleanup).toBeTruthy();
    const root = tmp();
    const folder = mkdtempSync(join(root, "codeden-mac-check."));
    // What `mktemp -d "$TMPDIR/codeden-mac-check.XXXXXX"` gives with such a TMPDIR.
    const work = `${root}//${folder.slice(root.length + 1)}`;
    const app = write(join(folder, "app.sh"), "echo up\nwhile :; do sleep 1; done\n");
    const child = spawn("bash", [realpathSync(app)], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const ended = new Promise((resolve) => child.once("exit", (_, signal) => resolve(signal)));
      await new Promise((resolve) => child.stdout.once("data", resolve));
      const script = `set -euo pipefail\nwork="$1"\npids=""\n${cleanup}\ncleanup`;
      // This shell's own arguments hold the folder without a slash after it, so it isn't matched.
      const run = spawnSync("bash", ["-s", "--", work], { input: script, encoding: "utf8" });
      expect(run.stderr).toBe("");
      expect(await ended).toBe("SIGKILL");
      expect(existsSync(folder)).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

describe("the update an Intel copy installs", () => {
  // The files of latest-mac.yml, in its order: the Intel archive is first and is its `path`.
  const files = ["x64.zip", "arm64.zip", "x64.dmg", "arm64.dmg"].map((name) => {
    const url = `CodeHarden-2026.1230.1149-${name}`;
    return { url: new URL(url, "https://example.com/"), info: { url, sha512: "" } };
  });
  type Files = typeof files;
  const pick = (MacUpdater as unknown as { filterFilesForArch(f: Files, arm: boolean): Files })
    .filterFilesForArch;
  const names = (arm: boolean) => pick(files, arm).map((f) => f.info.url.split("-").pop());

  it("is the Apple silicon build on an Apple silicon Mac, the Intel build on an Intel Mac", () => {
    expect(names(true)).toEqual(["arm64.zip", "arm64.dmg"]);
    expect(names(false)).toEqual(["x64.zip", "x64.dmg"]);
  });
});
