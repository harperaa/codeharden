import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  HARDEN_PACKAGE_NAME,
  HARDEN_PRODUCT_NAME,
  HARDEN_VERSION,
  type HardenServingBuild,
  hardenServingBuildLabel,
} from "@codeden/contracts";
import { findImageSource, type ImageSource } from "../../execution/docker/image";

/**
 * Where this build's runner bundle is: the files a cloud sandbox's runner image is made from
 * (`runner.js`, `cli.js`, their chunks, the notices, the Dockerfile and the package manifest;
 * upstream's `ImageSource`). Upstream's lookup finds it in the npm package and in a built
 * checkout; the desktop app carries the same files as `app/runner-bundle/`, laid out as the npm
 * package is (`dist/`, `dist/docker/Dockerfile`, `package.json`), which only this lookup knows
 * (`apps/desktop/scripts/harden-runner-bundle.mjs` stages it).
 */

/** The folder of the desktop app (beside its `dist/`) that holds the runner bundle. */
export const RUNNER_BUNDLE_DIR = "runner-bundle";

export interface RunnerBundleLookup {
  /** The bundle, or null when this build has none. */
  source: ImageSource | null;
  /** Which build is running: the npm package, the desktop app or a development checkout. */
  build: HardenServingBuild;
  /** Why there is no bundle, in words that fit the build (safe to show); null with a bundle. */
  problem: string | null;
}

export interface RunnerBundleWhere {
  /** The folder of the running bundle (`dist/` when bundled). */
  here?: string;
  /** Upstream's lookup (the npm package, a built checkout). */
  upstream?: () => ImageSource | null;
  /** Whether this process is the desktop app's server (Electron's binary as Node.js). */
  desktop?: boolean;
}

/** The npm package's layout around a `dist/` folder, when all four of its parts are there. */
function packageLayout(distDir: string): ImageSource | null {
  const source = {
    distDir,
    dockerfile: join(distDir, "docker", "Dockerfile"),
    packageJson: join(dirname(distDir), "package.json"),
  };
  const complete =
    existsSync(join(distDir, "runner.js")) &&
    existsSync(join(distDir, "cli.js")) &&
    existsSync(source.dockerfile) &&
    existsSync(source.packageJson);
  return complete ? source : null;
}

/**
 * A CodeHarden checkout above `here`: the workspace file beside the CLI's and the server's
 * packages. Never an installed package (anything under `node_modules`), whatever workspace it
 * happens to be installed in.
 */
function inCheckout(here: string): boolean {
  let dir = resolve(here);
  if (dir.split(sep).includes("node_modules")) return false;
  for (let i = 0; i < 7; i++) {
    if (
      existsSync(join(dir, "pnpm-workspace.yaml")) &&
      existsSync(join(dir, "apps", "cli", "package.json")) &&
      existsSync(join(dir, "apps", "server", "package.json"))
    ) {
      return true;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return false;
}

/** Which build is running: a checkout (the desktop app run from one too), the app, the package. */
export function servingBuild(where: RunnerBundleWhere = {}): HardenServingBuild {
  if (inCheckout(where.here ?? import.meta.dirname)) return "checkout";
  const desktop = where.desktop ?? typeof process.versions.electron === "string";
  return desktop ? "desktop" : "package";
}

/** Why there is no runner bundle, in words that fit the build (safe to show). */
export function runnerBundleProblem(build: HardenServingBuild, version = HARDEN_VERSION): string {
  const served = `The server behind this page is ${hardenServingBuildLabel(build, version)}`;
  switch (build) {
    case "checkout":
      return `${served} that has not been built, so it has no runner bundle to put in a cloud sandbox: run \`pnpm build\`, or use an installed ${HARDEN_PRODUCT_NAME}.`;
    case "desktop":
      return `${served}, which has no runner bundle to put in a cloud sandbox (a build from before the desktop app carried one, or a damaged install): install the current ${HARDEN_PRODUCT_NAME} desktop release, or quit the app and run the ${HARDEN_PACKAGE_NAME} npm package.`;
    case "package":
      return `${served}, which is missing the runner bundle that cloud sandboxes are made from: reinstall the ${HARDEN_PACKAGE_NAME} package.`;
  }
}

/**
 * This build's runner bundle: upstream's lookup first (the npm package, a built checkout run
 * from source), then the desktop app's `runner-bundle/`, then a built checkout's `apps/cli/dist`
 * seen from the desktop app's own bundle (`pnpm desktop:dev`). With which build this is, and,
 * when none has it, what to do about it.
 */
export function findRunnerBundle(where: RunnerBundleWhere = {}): RunnerBundleLookup {
  const here = where.here ?? import.meta.dirname;
  const build = servingBuild({ ...where, here });
  const source =
    (where.upstream ?? findImageSource)() ??
    packageLayout(join(here, "..", RUNNER_BUNDLE_DIR, "dist")) ??
    packageLayout(join(here, "..", "..", "cli", "dist"));
  if (source) return { source, build, problem: null };
  return { source: null, build, problem: runnerBundleProblem(build) };
}
