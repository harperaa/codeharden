import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { push } from "../src/git/ops";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

/**
 * `git.push` (#127): a remote that starts with `-` must never reach git as an option. An option
 * such as `--receive-pack` names a program git runs on the host.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

describe.skipIf(process.platform === "win32")("git.push remote", () => {
  it("never runs a program named by a remote that starts with -", async () => {
    const repo = makeRepo();
    const scratch = tempDir("codeden-push-probe-");
    dirs.push(repo, scratch);
    // Commonly set by users: lets a push without an upstream go ahead.
    sh(repo, "config", "push.autoSetupRemote", "true");
    const marker = join(scratch, "ran");
    const program = join(scratch, "probe.sh");
    write(scratch, "probe.sh", `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(program, 0o755);

    await expect(
      push({ name: "git.push", cwd: repo, remote: `--receive-pack=${program}` }),
    ).rejects.toThrow(/cannot start with -/);
    expect(existsSync(marker)).toBe(false);
  });
});
