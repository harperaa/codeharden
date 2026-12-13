import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  defaultShell,
  defaultShellArgs,
} from "../../../packages/providers/src/util/shell-command.ts";
import { trialEnv, trialPaths } from "./trial-files.mjs";
import { CREDENTIALED_TOOLS, shimMessage, writeTrialShell } from "./trial-shell.mjs";

// The second verification, T2: the trial's terminal was a login shell, whose system start-up
// files put /usr/local/bin and Homebrew back on the PATH, and it found the real `gh` there. Now
// the trial's SHELL is a wrapper that isn't a login shell, reads no start-up file and keeps the
// trial's private PATH, with shims in front that make credentialed tools refuse. Everything here
// runs in a folder of the test's own, with a made-up HOME; the real home is never looked at.

const posix = process.platform !== "win32";
let root;
let paths;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "trial-shell-"));
  paths = trialPaths(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(!posix)("the trial's shell (T2)", () => {
  it("is the SHELL of the trial's environment, which the app never starts as a login shell", () => {
    const env = trialEnv(paths, {
      SHELL: "/bin/zsh",
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin",
    });
    expect(env.SHELL).toBe(paths.shell);
    expect(defaultShell(env, "darwin")).toBe(paths.shell);
    expect(defaultShellArgs(env.SHELL, "darwin")).toEqual([]);
    const dirs = env.PATH.split(":");
    expect(dirs[0]).toBe(paths.shims);
    expect(dirs).not.toContain("/usr/local/bin");
    expect(dirs).not.toContain("/opt/homebrew/bin");
  });

  it("reads no start-up file and keeps the private PATH, interactive or not", () => {
    writeTrialShell(paths);
    const home = mkdtempSync(join(root, "user-"));
    // Start-up files that would add the system's tool folders back, as /etc/zprofile does.
    for (const name of [".profile", ".bash_profile", ".bashrc", ".zprofile", ".zshrc"]) {
      writeFileSync(join(home, name), 'echo STARTUP-READ\nPATH="/usr/local/bin:$PATH"\n');
    }
    const env = { HOME: home, PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin" };
    for (const args of [
      ["-c", 'echo "$PATH"'],
      ["-i", "-c", 'echo "$PATH"'],
    ]) {
      const run = spawnSync(paths.shell, args, { env, encoding: "utf8" });
      expect(run.status, args.join(" ")).toBe(0);
      expect(run.stdout).not.toContain("STARTUP-READ");
      expect(run.stdout.trim()).toBe(
        [paths.shims, paths.bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      );
    }
  });

  it("finds the shim for gh, which says it isn't available and fails", () => {
    writeTrialShell(paths);
    const env = { HOME: root, PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin" };
    const which = spawnSync(paths.shell, ["-c", "command -v gh"], { env, encoding: "utf8" });
    expect(which.stdout.trim()).toBe(join(paths.shims, "gh"));
    const gh = spawnSync(paths.shell, ["-c", "gh auth status"], { env, encoding: "utf8" });
    expect(gh.status).toBe(1);
    expect(gh.stderr).toContain(shimMessage("gh"));
  });

  it("every credentialed tool's shim refuses", () => {
    writeTrialShell(paths);
    for (const name of CREDENTIALED_TOOLS) {
      const run = spawnSync(join(paths.shims, name), ["login"], { encoding: "utf8" });
      expect(run.status, name).toBe(1);
      expect(run.stderr, name).toContain("not available in the trial");
    }
  });
});
