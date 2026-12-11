import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { VERCEL_RUNNER_BASE_IMAGE, VERCEL_RUNNER_PINS } from "@codeden/contracts";
import { writeContext } from "../../../../execution/docker/image";
import { findRunnerBundle } from "../../runner-bundle";
import AGENTS_LOCK from "./agents-lock.json";

/**
 * What goes into Vercel's runner snapshot (`docs/codeharden-cloud-sandboxes.md` §5.4): this
 * build's runner bundle (the same files upstream's Docker image is built from), the script that
 * installs it, and the pinned versions. Its digest names the snapshot, so any change to the
 * recipe prepares again without anyone bumping a number. Nothing secret is in it: no token, no
 * key, no environment.
 */

/** Where the bundle lives in the sandbox, and the runner's home (the sandbox user's). */
export const VERCEL_APP_DIR = "/opt/codeharden";
export const VERCEL_UPLOAD_DIR = "/vercel/.codeharden-upload";
export const VERCEL_RUNNER_HOME = "/vercel/.codeharden";

/** One file to upload, by its path under the upload folder. */
export interface RecipeFile {
  path: string;
  data: Buffer;
}

/** Where the agent CLIs are installed from their shipped lockfile, and the commands they give. */
export const VERCEL_AGENTS_DIR = "/opt/codeharden-agents";
const AGENT_BINS = ["claude", "codex", "opencode"] as const;

/**
 * The agent CLIs' shipped lockfile (`agents-lock.json`, made with `npm install
 * --package-lock-only --ignore-scripts` for exactly the versions in `VERCEL_RUNNER_PINS`): every
 * package of their trees, the platform binaries included, at an exact version with its registry
 * URL and integrity hash (final review, the runner image's floating dependencies). `npm ci`
 * installs exactly that and refuses a tarball whose hash differs. A test holds it to the pins.
 */
export function agentsLock(): { manifest: object; lock: typeof AGENTS_LOCK } {
  const root = AGENTS_LOCK.packages[""];
  return {
    manifest: { name: root.name, private: true, dependencies: root.dependencies },
    lock: AGENTS_LOCK,
  };
}

/**
 * The install script, run as root once in the builder sandbox. It installs the build tools
 * node-pty needs, the runner's runtime dependencies, Google Chrome (the runner launches the
 * `chrome` channel and never downloads a browser itself), the agent CLIs from their lockfile
 * (`npm ci`: exact versions, integrity checked) and the two command wrappers, and lets git work
 * in the runner's folders whoever made their files.
 */
export function prepareScript(): string {
  return [
    "#!/bin/sh",
    "set -eu",
    "export DEBIAN_FRONTEND=noninteractive",
    `APP=${VERCEL_APP_DIR}`,
    'echo "step: system packages"',
    "apt-get update -qq",
    "apt-get install -y -qq --no-install-recommends python3 make g++ git ca-certificates >/dev/null",
    'echo "step: runner bundle"',
    'rm -rf "$APP" && mkdir -p "$APP"',
    `cp -R ${VERCEL_UPLOAD_DIR}/codeden/. "$APP"/`,
    'cd "$APP" && npm install --omit=dev --no-audit --no-fund --loglevel=error',
    'echo "step: browser"',
    'cd "$APP" && npx --no-install playwright-core install --with-deps chrome',
    'echo "step: agent CLIs"',
    // Their install scripts stay on: Claude Code's and OpenCode's pick their platform binary.
    `rm -rf ${VERCEL_AGENTS_DIR} && mkdir -p ${VERCEL_AGENTS_DIR}`,
    `cp ${VERCEL_UPLOAD_DIR}/agents/package.json ${VERCEL_UPLOAD_DIR}/agents/package-lock.json ${VERCEL_AGENTS_DIR}/`,
    `cd ${VERCEL_AGENTS_DIR} && npm ci --omit=dev --no-audit --no-fund --loglevel=error`,
    ...AGENT_BINS.map(
      (bin) => `ln -sf ${VERCEL_AGENTS_DIR}/node_modules/.bin/${bin} /usr/local/bin/${bin}`,
    ),
    'echo "step: wrappers"',
    "printf '#!/bin/sh\\nexec node /opt/codeharden/dist/cli.js \"$@\"\\n' > /usr/local/bin/codeden",
    "printf '#!/bin/sh\\nexec node /opt/codeharden/dist/runner.js \"$@\"\\n' > /usr/local/bin/codeden-runner",
    "chmod 755 /usr/local/bin/codeden /usr/local/bin/codeden-runner",
    'git config --system user.name "CodeHarden"',
    'git config --system user.email "codeharden@localhost"',
    "git config --system init.defaultBranch main",
    `git config --system --add safe.directory '${VERCEL_RUNNER_HOME}/*'`,
    `rm -rf ${VERCEL_UPLOAD_DIR}`,
    'echo "step: versions"',
    "node --version; git --version; google-chrome --version || true",
    "claude --version || true; codex --version || true; opencode --version || true",
    `test -f "$APP/node_modules/node-pty/build/Release/pty.node" && echo "node-pty: built" || echo "node-pty: missing"`,
    "echo done",
    "",
  ].join("\n");
}

/** Every file under `dir`, by its path relative to it. */
function walk(dir: string, root = dir): RecipeFile[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path, root);
    return [{ path: relative(root, path).split("\\").join("/"), data: readFileSync(path) }];
  });
}

/**
 * The files to upload (the bundle laid out as upstream's Docker context, without its Dockerfile,
 * plus the script) and their digest; null when this build has no runner bundle (a checkout that
 * was never built, or a desktop app from before it carried one: `findRunnerBundle`).
 */
export function runnerRecipe(
  version: string,
  source = findRunnerBundle().source,
): { files: RecipeFile[]; digest: string } | null {
  if (!source) return null;
  const dir = mkdtempSync(join(tmpdir(), "codeharden-vercel-recipe-"));
  try {
    writeContext(source, dir, version);
    const agents = agentsLock();
    const files = walk(dir)
      .filter((f) => f.path !== "Dockerfile")
      .concat([
        { path: "prepare.sh", data: Buffer.from(prepareScript()) },
        {
          path: "agents/package.json",
          data: Buffer.from(`${JSON.stringify(agents.manifest, null, 2)}\n`),
        },
        {
          path: "agents/package-lock.json",
          data: Buffer.from(`${JSON.stringify(agents.lock, null, 2)}\n`),
        },
      ])
      .sort((a, b) => a.path.localeCompare(b.path));
    return { files, digest: recipeDigest(files) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The digest of the files, the base image and the pins: what the snapshot is made of. */
export function recipeDigest(files: RecipeFile[]): string {
  const hash = createHash("sha256");
  hash.update(`${VERCEL_RUNNER_BASE_IMAGE}\0${JSON.stringify(VERCEL_RUNNER_PINS)}\0`);
  for (const file of files) {
    hash.update(`${file.path}\0`);
    hash.update(file.data);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}
