// The runner bundle in the desktop app: the files a cloud sandbox's runner image is made from,
// the same ones the npm package's `dist` carries (`runner.js`, `cli.js`, their chunks,
// THIRD-PARTY-NOTICES.txt, the Dockerfile) and the npm package's own `package.json`. They are
// never run in the app; the server uploads them to a sandbox. scripts/package.mjs stages them
// as `app/runner-bundle/`, laid out as the npm package is, from the `apps/cli/dist` the same
// `pnpm build` made; the afterPack hook checks the packed app still has every staged file. The
// server finds them through apps/server/src/harden/sandboxes/runner-bundle.ts.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { releaseManifest } from "../../../scripts/harden/npm-release.mjs";
import { readHardenVersion } from "../../../scripts/harden/version-define.mjs";

/** The folder beside the app's `dist/`; the server's lookup names the same one. */
export const RUNNER_BUNDLE_DIR = "runner-bundle";

/** What the server's lookup needs to find, relative to the bundle folder. */
export const RUNNER_BUNDLE_REQUIRED = [
  "dist/runner.js",
  "dist/cli.js",
  "dist/THIRD-PARTY-NOTICES.txt",
  "dist/docker/Dockerfile",
  "package.json",
];

/**
 * The bundle's files in the CLI's `dist`: the top-level `.js` files and the notices, the files
 * upstream's image context takes (source maps, the web UI and the migrations stay out).
 */
export function runnerBundleFiles(distDir) {
  return readdirSync(distDir, { withFileTypes: true })
    .filter((e) => e.isFile() && (e.name.endsWith(".js") || e.name === "THIRD-PARTY-NOTICES.txt"))
    .map((e) => e.name)
    .sort();
}

/** Every file under `dir`, by its path relative to `root`, with `/` separators. */
function walk(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return walk(path, root);
    return [relative(root, path).split("\\").join("/")];
  });
}

/**
 * Copy the bundle from `cliDist` (the built `apps/cli/dist`) into `<appDir>/runner-bundle`, with
 * `manifest` (the npm package's `package.json`, as an object) beside it. Returns its file count
 * and size. Fails when the CLI was not built: the app must never ship without it.
 */
export function stageRunnerBundle(cliDist, appDir, manifest) {
  for (const name of ["runner.js", "cli.js", "THIRD-PARTY-NOTICES.txt", "docker/Dockerfile"]) {
    if (!existsSync(join(cliDist, name))) {
      throw new Error(`${join(cliDist, name)} is missing: run \`pnpm build\` first`);
    }
  }
  const target = join(appDir, RUNNER_BUNDLE_DIR);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, "dist", "docker"), { recursive: true });
  for (const name of runnerBundleFiles(cliDist)) {
    cpSync(join(cliDist, name), join(target, "dist", name));
  }
  cpSync(join(cliDist, "docker", "Dockerfile"), join(target, "dist", "docker", "Dockerfile"));
  writeFileSync(join(target, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const files = walk(target);
  const bytes = files.reduce((sum, file) => sum + statSync(join(target, file)).size, 0);
  return { files: files.length, bytes };
}

/**
 * Stage the bundle of this checkout's `pnpm build` into the desktop app's stage, with the
 * `package.json` the npm package of this release carries (`releaseManifest`, the same function
 * the npm release packs with), so both builds of a release hand a sandbox the same files.
 */
export function stageDesktopRunnerBundle(desktopRoot, stage, channel) {
  const cli = join(desktopRoot, "..", "cli");
  const pkg = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
  const manifest = releaseManifest(pkg, { hardenVersion: readHardenVersion(), channel });
  const { files, bytes } = stageRunnerBundle(join(cli, "dist"), stage, manifest);
  console.log(`staged the runner bundle: ${files} files, ${(bytes / 1e6).toFixed(1)} MB`);
}

/**
 * The staged runner bundle's files missing from the packed app folder (`resources/app`); empty
 * when the stage has no bundle (nothing to compare) or every file arrived.
 */
export function missingPackedRunnerBundle(stageDir, packedAppDir) {
  const staged = join(stageDir, RUNNER_BUNDLE_DIR);
  if (!existsSync(staged)) return [];
  const expected = [...new Set([...walk(staged), ...RUNNER_BUNDLE_REQUIRED])];
  return expected
    .filter((file) => !existsSync(join(packedAppDir, RUNNER_BUNDLE_DIR, file)))
    .map((file) => `${RUNNER_BUNDLE_DIR}/${file}`);
}

/** Throws when files of the staged runner bundle did not reach the packed app. */
export function checkPackedRunnerBundle(stageDir, packedAppDir) {
  const missing = missingPackedRunnerBundle(stageDir, packedAppDir);
  if (missing.length) {
    throw new Error(
      `The packed app lacks part of its runner bundle (${packedAppDir}): ${missing.join(", ")}`,
    );
  }
}
