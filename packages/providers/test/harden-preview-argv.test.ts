import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnPreview } from "../src/harden/dev-preview/process";

/**
 * Prod preview's steps start with no shell (`SpawnSpec.argv`): a shell profile that exports a
 * token (`~/.zshenv`, `~/.zprofile`) never adds it to the step's environment. A home folder of the
 * test's own stands in for yours, with a profile that exports a token.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "preview-argv-home-"));
  dirs.push(home);
  const line = "export GH_TOKEN=from-profile\nexport NPM_TOKEN=from-profile\n";
  for (const file of [".zshenv", ".zprofile", ".bash_profile", ".profile"]) {
    writeFileSync(join(home, file), line);
  }
  return home;
}

async function output(spec: Parameters<typeof spawnPreview>[0]): Promise<string> {
  let text = "";
  const proc = spawnPreview({ ...spec, onOutput: (t) => (text += t) });
  await proc.exited;
  proc.killNow();
  return text.trim();
}

const print = "console.log([process.env.GH_TOKEN, process.env.NPM_TOKEN].join(','))";

describe("a step started with no shell", () => {
  it("gets only the environment it is given, whatever the shell profile exports", async () => {
    const home = fakeHome();
    const env = { PATH: process.env.PATH ?? "", HOME: home, SHELL: "/bin/zsh" };
    const text = await output({
      command: "node -e …",
      argv: { file: process.execPath, args: ["-e", print] },
      cwd: home,
      env,
      onOutput: () => {},
    });
    expect(text).toBe(",");
  });

  it.skipIf(!existsSync("/bin/zsh"))(
    "keeps a zsh a build script starts from your .zshenv when ZDOTDIR is an empty folder",
    async () => {
      const home = fakeHome();
      const empty = join(home, "shell-empty");
      mkdirSync(empty);
      const env = { PATH: process.env.PATH ?? "", HOME: home };
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell variable, not a template
      const zsh = { file: "/bin/zsh", args: ["-c", 'echo "${GH_TOKEN:-none}"'] };
      const base = { command: "zsh", argv: zsh, cwd: home, onOutput: () => {} };
      // The test can tell: without ZDOTDIR, zsh reads the profile's token.
      expect(await output({ ...base, env })).toBe("from-profile");
      expect(await output({ ...base, env: { ...env, ZDOTDIR: empty } })).toBe("none");
    },
  );
});
