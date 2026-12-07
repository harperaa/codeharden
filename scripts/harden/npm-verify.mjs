#!/usr/bin/env node
// Check a published CodeHarden release the way a person would use it: from the public registry.
// No token and no sign-in: it only reads the registry, and everything it installs or writes is in
// one new temporary folder, removed at the end.
//
//   node scripts/harden/npm-verify.mjs                      the release in VERSION
//   node scripts/harden/npm-verify.mjs --version 2026.0105.0518 --no-expect-latest
//
// 1. Reads the package's metadata from the registry: the version must be published and, unless
//    `--no-expect-latest`, be what `latest` points to.
// 2. Installs exactly that version into a new empty temporary folder, with the registry named and
//    npm's config and cache inside that folder.
// 3. Runs the installed CLI's `--version`: the bare package version (CODEDEN_NO_SWITCH=1) must be
//    the npm form of the CodeHarden version, and the version line must name the CodeHarden version
//    and the upstream version of the release tag (`apps/cli/package.json` at `v<VERSION>`).
// 4. Exits 1 with a plain message on any difference.
//
// `scripts/harden/publish.sh` runs it after a publish, with retries while the registry catches up.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readHardenChannel } from "./channel-define.mjs";
import { npmVersion } from "./npm-release.mjs";
import { NPM_REGISTRY } from "./npm-release-messages.mjs";
import { readHardenVersion } from "./version-define.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** The version line a build prints: `CodeHarden 2026.0105.0518 · CodeDen 0.7.11 (upstream)`. */
export function expectedVersionLine({ productName, hardenVersion, upstreamVersion }) {
  return `${productName} ${hardenVersion} · CodeDen ${upstreamVersion} (upstream)`;
}

/**
 * What is wrong with the registry's metadata for the release; null when it is right. `meta` is
 * the package document (`GET <registry>/<name>`), or null when the registry has no such package.
 */
export function metadataProblem(meta, { packageName, version, expectLatest = true }) {
  if (!meta || typeof meta !== "object") return `${packageName} is not on the registry`;
  const versions = meta.versions && typeof meta.versions === "object" ? meta.versions : {};
  if (!Object.hasOwn(versions, version)) return `${packageName}@${version} is not published`;
  const latest = meta["dist-tags"]?.latest;
  if (expectLatest && latest !== version) {
    return `${packageName}'s latest points to ${latest ?? "nothing"}, not ${version}`;
  }
  return null;
}

/**
 * The registry's document for a package: `<registry>/codeharden`, `<registry>/@acme%2fharden`.
 * Every character of the name is encoded except a scope's leading `@`.
 */
export function metadataUrl(registry, packageName) {
  const scoped = packageName.startsWith("@");
  const encoded = encodeURIComponent(scoped ? packageName.slice(1) : packageName);
  return `${registry}/${scoped ? "@" : ""}${encoded.replaceAll("%2F", "%2f")}`;
}

/** What the installed CLI reported wrong; empty when both versions are right. */
export function versionProblems({ bare, line }, release) {
  const problems = [];
  if (bare !== release.version) {
    problems.push(
      `the installed CLI reports the package version "${bare ?? ""}", not ${release.version}`,
    );
  }
  const expected = expectedVersionLine(release);
  if (!(line ?? "").startsWith(expected)) {
    problems.push(`the installed CLI's version line is "${line ?? ""}", not "${expected}"`);
  }
  return problems;
}

/** The upstream version the release tag was built from: `apps/cli/package.json` at the tag. */
export function upstreamVersionAt(tag, cwd = ROOT) {
  const shown = spawnSync("git", ["show", `${tag}:apps/cli/package.json`], {
    cwd,
    encoding: "utf8",
  });
  const text =
    shown.status === 0 ? shown.stdout : readFileSync(join(cwd, "apps/cli/package.json"), "utf8");
  return { version: JSON.parse(text).version, fromTag: shown.status === 0 };
}

// ---------------------------------------------------------------------------------------------

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const shell = process.platform === "win32";

class Retryable extends Error {}

async function fetchMetadata(registry, packageName) {
  const url = metadataUrl(registry, packageName);
  let response;
  try {
    response = await fetch(url, { headers: { accept: "application/json" } });
  } catch (error) {
    throw new Retryable(`could not reach ${registry}: ${error.cause?.message ?? error.message}`);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Retryable(`${url} answered ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Retryable(`${url} did not answer with JSON`);
  }
}

/** The last lines of npm's output, for a failure message. */
function tail(text, lines = 8) {
  return (text ?? "").trim().split(/\r?\n/).slice(-lines).join("\n");
}

/** Install `<name>@<version>` into `dir` with npm's config and cache inside it, nothing else. */
function install(dir, { packageName, version, registry }) {
  const project = join(dir, "project");
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), '{ "private": true }\n');
  writeFileSync(join(dir, "npmrc"), `registry=${registry}/\n`);
  writeFileSync(join(dir, "global-npmrc"), "");
  // npm's settings come only from this folder: none of this computer's (a sign-in included).
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)),
  );
  // Install scripts (node-gyp, prebuilt downloads) write caches and temporary files where these
  // say: all of them point inside the folder too.
  const temp = join(dir, "tmp");
  const env = {
    ...inherited,
    HOME: join(dir, "home"),
    USERPROFILE: join(dir, "home"),
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    XDG_CACHE_HOME: join(dir, "xdg-cache"),
    XDG_CONFIG_HOME: join(dir, "xdg-config"),
    XDG_DATA_HOME: join(dir, "xdg-data"),
    LOCALAPPDATA: join(dir, "local-app-data"),
    APPDATA: join(dir, "app-data"),
    npm_config_devdir: join(dir, "node-gyp"),
    npm_config_userconfig: join(dir, "npmrc"),
    npm_config_globalconfig: join(dir, "global-npmrc"),
    npm_config_cache: join(dir, "npm-cache"),
    npm_config_update_notifier: "false",
  };
  for (const folder of [env.HOME, temp]) mkdirSync(folder);
  const args = [
    "install",
    `${packageName}@${version}`,
    "--registry",
    registry,
    "--no-save",
    "--no-package-lock",
    "--no-audit",
    "--no-fund",
  ];
  const result = spawnSync(npm, args, { cwd: project, env, encoding: "utf8", shell });
  if (result.status !== 0) {
    const output = tail(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    throw new Retryable(
      `the install of ${packageName}@${version} failed${output ? `:\n${output}` : ""}`,
    );
  }
  const entry = join(project, "node_modules", packageName, "dist", "cli.js");
  if (!existsSync(entry)) {
    throw new Error(`the installed ${packageName}@${version} has no dist/cli.js`);
  }
  return { entry, env };
}

/** Run the installed CLI with `--version`, isolated from this computer's own CodeHarden home. */
function reported(dir, { entry, env }) {
  const home = join(dir, "codeharden-home");
  const run = (probe) => {
    const { CODEDEN_NO_SWITCH: _switch, ...rest } = env;
    const result = spawnSync(process.execPath, [entry, "--version", "--home", home], {
      env: probe ? { ...rest, CODEDEN_NO_SWITCH: "1" } : rest,
      encoding: "utf8",
    });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  // The updater's probe prints the bare package version; a person sees the version line.
  return { bare: run(true), line: run(false) };
}

const sleep = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

/** One attempt: the metadata, then the install and the CLI in a new temporary folder. */
async function attempt(release) {
  const meta = await fetchMetadata(release.registry, release.packageName);
  const problem = metadataProblem(meta, release);
  if (problem) throw new Retryable(problem);
  const dir = mkdtempSync(join(tmpdir(), "codeharden-npm-verify-"));
  try {
    const installed = install(dir, release);
    const problems = versionProblems(reported(dir, installed), release);
    if (problems.length > 0) throw new Error(problems.join("\n- "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function verify(release, { tries = 1, delaySeconds = 10, log = console.log } = {}) {
  for (let n = 1; ; n++) {
    try {
      await attempt(release);
      return;
    } catch (error) {
      if (!(error instanceof Retryable) || n >= tries) throw error;
      log(`Not yet (${error.message.split("\n")[0]}); trying again in ${delaySeconds}s ...`);
      await sleep(delaySeconds);
    }
  }
}

const USAGE = `Usage: node scripts/harden/npm-verify.mjs [options]

  --version <ver>            the CodeHarden version to check (default: VERSION)
  --upstream-version <ver>   the upstream version it must report (default: apps/cli/package.json
                             at the tag v<ver>, or in this checkout when the tag is missing)
  --no-expect-latest         don't require npm's latest to point to this version
  --retries <n>              tries while the registry catches up (default 1)
  --retry-delay <seconds>    the wait between tries (default 10)
  --registry <url>           another registry (tests only; default ${NPM_REGISTRY})
`;

function fail(message) {
  console.error(`\nnpm verify: ${message}`);
  process.exit(1);
}

async function main() {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      "upstream-version": { type: "string" },
      "no-expect-latest": { type: "boolean" },
      retries: { type: "string", default: "1" },
      "retry-delay": { type: "string", default: "10" },
      registry: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return void console.log(USAGE);
  const tries = Number(values.retries);
  const delaySeconds = Number(values["retry-delay"]);
  if (!Number.isInteger(tries) || tries < 1) fail("--retries must be a whole number, 1 or more");
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0)
    fail("--retry-delay must be 0 or more seconds");

  let release;
  try {
    const channel = readHardenChannel(process.env, { strict: true });
    const hardenVersion = values.version ?? readHardenVersion();
    const version = npmVersion(hardenVersion);
    const tag = `v${hardenVersion}`;
    let upstreamVersion = values["upstream-version"];
    if (!upstreamVersion) {
      const found = upstreamVersionAt(tag);
      upstreamVersion = found.version;
      if (!found.fromTag) {
        console.log(`The tag ${tag} is not here: using this checkout's upstream version.`);
      }
    }
    release = {
      packageName: channel.packageName,
      productName: channel.productName,
      hardenVersion,
      version,
      upstreamVersion,
      registry: (values.registry ?? NPM_REGISTRY).replace(/\/+$/, ""),
      expectLatest: !values["no-expect-latest"],
    };
  } catch (error) {
    fail(error.message);
  }

  console.log(
    `Checking ${release.packageName}@${release.version} on ${release.registry} (CodeHarden ${release.hardenVersion}, upstream ${release.upstreamVersion})`,
  );
  try {
    await verify(release, { tries, delaySeconds });
  } catch (error) {
    fail(`the published package is not right:\n- ${error.message}`);
  }
  console.log(`\nThe published ${release.packageName}@${release.version} installs and runs.`);
  if (release.expectLatest) console.log(`  latest:   ${release.version}`);
  console.log(`  reports:  ${expectedVersionLine(release)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
