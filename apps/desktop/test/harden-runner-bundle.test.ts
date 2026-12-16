/**
 * The runner bundle the desktop app carries for cloud sandboxes: staged from the built CLI the
 * way the npm package carries it, and checked in the packed app by the afterPack hook. No real
 * packaging run: the stage and the packed app are folders made here.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkPackedRunnerBundle,
  missingPackedRunnerBundle,
  RUNNER_BUNDLE_DIR,
  RUNNER_BUNDLE_REQUIRED,
  stageRunnerBundle,
} from "../scripts/harden-runner-bundle.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tmp(): string {
  const root = mkdtempSync(join(tmpdir(), "codeharden-desktop-bundle-"));
  roots.push(root);
  return root;
}

function write(file: string, data = "x"): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/** A built `apps/cli/dist`: the bundle, its maps, the web UI, the migrations and the Dockerfile. */
function cliDist(root: string): string {
  const dist = join(root, "cli", "dist");
  for (const name of ["cli.js", "runner.js", "commands-abc.js", "src-def.js"]) {
    write(join(dist, name), `// ${name}`);
    write(join(dist, `${name}.map`), "{}");
  }
  write(join(dist, "THIRD-PARTY-NOTICES.txt"), "notices");
  write(join(dist, "docker", "Dockerfile"), "FROM node:24");
  write(join(dist, "web", "index.html"), "<html>");
  write(join(dist, "drizzle", "0001", "migration.sql"), "select 1;");
  write(join(dist, "templates", "a.md"), "template");
  return dist;
}

const MANIFEST = {
  name: "codeharden",
  version: "2026.1201.1514",
  dependencies: { "node-pty": "1.1.0", "playwright-core": "1.64.1" },
};

describe("staging the runner bundle", () => {
  it("copies the npm package's bundle files and its manifest, nothing else", () => {
    const root = tmp();
    const stage = join(root, "stage");
    const { files, bytes } = stageRunnerBundle(cliDist(root), stage, MANIFEST);
    const bundle = join(stage, RUNNER_BUNDLE_DIR);
    for (const file of RUNNER_BUNDLE_REQUIRED)
      expect(() => readFileSync(join(bundle, file))).not.toThrow();
    expect(readFileSync(join(bundle, "dist", "commands-abc.js"), "utf8")).toBe(
      "// commands-abc.js",
    );
    expect(JSON.parse(readFileSync(join(bundle, "package.json"), "utf8"))).toEqual(MANIFEST);
    // 4 scripts, the notices, the Dockerfile and the manifest: no maps, web UI or migrations.
    expect(files).toBe(7);
    expect(bytes).toBeGreaterThan(0);
    for (const left of ["dist/cli.js.map", "dist/web", "dist/drizzle", "dist/templates"]) {
      expect(() => readFileSync(join(bundle, left))).toThrow();
    }
  });

  it("refuses a CLI that was not built", () => {
    const root = tmp();
    expect(() =>
      stageRunnerBundle(join(root, "cli", "dist"), join(root, "stage"), MANIFEST),
    ).toThrow(/runner\.js is missing: run `pnpm build` first/);
    const dist = cliDist(root);
    rmSync(join(dist, "docker"), { recursive: true });
    expect(() => stageRunnerBundle(dist, join(root, "stage"), MANIFEST)).toThrow(
      /Dockerfile is missing/,
    );
  });

  it("uses the folder name the server looks for", () => {
    const server = readFileSync(
      join(
        import.meta.dirname,
        "..",
        "..",
        "server",
        "src",
        "harden",
        "sandboxes",
        "runner-bundle.ts",
      ),
      "utf8",
    );
    expect(server).toContain(`export const RUNNER_BUNDLE_DIR = "${RUNNER_BUNDLE_DIR}";`);
  });
});

describe("the packed app's runner bundle (afterPack)", () => {
  it("passes when every staged file reached the packed app", () => {
    const root = tmp();
    const stage = join(root, "stage");
    stageRunnerBundle(cliDist(root), stage, MANIFEST);
    const packed = join(root, "packed", "resources", "app");
    stageRunnerBundle(cliDist(join(root, "again")), packed, MANIFEST);
    expect(missingPackedRunnerBundle(stage, packed)).toEqual([]);
    expect(() => checkPackedRunnerBundle(stage, packed)).not.toThrow();
  });

  it("fails the build when the packager left part of it out", () => {
    const root = tmp();
    const stage = join(root, "stage");
    stageRunnerBundle(cliDist(root), stage, MANIFEST);
    const packed = join(root, "packed", "resources", "app");
    stageRunnerBundle(cliDist(join(root, "again")), packed, MANIFEST);
    rmSync(join(packed, RUNNER_BUNDLE_DIR, "dist", "docker"), { recursive: true });
    rmSync(join(packed, RUNNER_BUNDLE_DIR, "dist", "src-def.js"));
    expect(missingPackedRunnerBundle(stage, packed).sort()).toEqual([
      `${RUNNER_BUNDLE_DIR}/dist/docker/Dockerfile`,
      `${RUNNER_BUNDLE_DIR}/dist/src-def.js`,
    ]);
    expect(() => checkPackedRunnerBundle(stage, packed)).toThrow(/lacks part of its runner bundle/);
  });

  it("has nothing to compare when the stage carries no bundle", () => {
    const root = tmp();
    expect(missingPackedRunnerBundle(join(root, "stage"), join(root, "packed"))).toEqual([]);
  });

  it("runs in the builder's afterPack hook, on the packed app's resources/app", async () => {
    const root = tmp();
    const stage = join(root, "stage");
    stageRunnerBundle(cliDist(root), stage, MANIFEST);
    const out = join(root, "linux-unpacked");
    mkdirSync(join(out, "resources", "app", "node_modules"), { recursive: true });
    // A non-literal specifier: the config is plain JavaScript without type declarations.
    const file = "../electron-builder.config.mjs";
    const config = (await import(/* @vite-ignore */ file)) as {
      prepareNativeModules: (context: object) => Promise<void>;
    };
    const context = {
      appOutDir: out,
      electronPlatformName: "linux",
      arch: 1,
      packager: { appInfo: { productFilename: "CodeHarden" }, info: { appDir: stage } },
    };
    await expect(config.prepareNativeModules(context)).rejects.toThrow(
      /lacks part of its runner bundle/,
    );
  });
});
