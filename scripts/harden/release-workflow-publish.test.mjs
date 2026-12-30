// The two steps of the Release CodeHarden workflow that publish, run as they are written there
// with `npm` and `gh` replaced: a version goes to npm at most once, whatever stopped before,
// and a published GitHub release keeps the files people may be downloading.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stepScript, workflowFile } from "./test-support/workflow.mjs";

const workflow = workflowFile("harden-release.yml");

/**
 * Runs a step in a new folder after `prelude`, with the runner's temp folder as the step before
 * leaves it; `calls` is what the stubs wrote to `calls`, that folder written as TEMP.
 */
function runStep(name, prelude, env = {}, files = []) {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-publish-step-"));
  const temp = join(dir, "temp");
  try {
    for (const made of ["npm-package", "release-files"]) {
      mkdirSync(join(temp, made), { recursive: true });
    }
    for (const file of files) writeFileSync(join(temp, "release-files", file), file);
    writeFileSync(join(dir, "calls"), "");
    const result = spawnSync("bash", ["-c", `${prelude}\n${stepScript(workflow, name)}`], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, CALLS: join(dir, "calls"), RUNNER_TEMP: temp, ...env },
    });
    return {
      status: result.status,
      log: result.stdout + result.stderr,
      calls: readFileSync(join(dir, "calls"), "utf8")
        .replaceAll(temp, "TEMP")
        .split("\n")
        .filter(Boolean),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// `npm view` answers with ON_NPM, or with what a publish left behind (AFTER).
const NPM = `
sleep() { :; }
npm() {
  case "$1" in
    --version) echo "$NPM_CLI" ;;
    view)
      if [ "$REGISTRY" = down ]; then echo "npm error code ETIMEDOUT" >&2; return 1; fi
      local there="$ON_NPM"
      if grep -q publish "$CALLS"; then there="$AFTER"; fi
      if [ -z "$there" ]; then echo "npm error code E404" >&2; return 1; fi
      echo "$there" ;;
    publish) echo "in $PWD: $*" >> "$CALLS"; return "$PUBLISH_EXIT" ;;
  esac
}`;
const publish = (env = {}) =>
  runStep("Publish, unless the version is there already", NPM, {
    SPEC: "example@2026.105.518",
    FILE: "example-2026.105.518.tgz",
    INTEGRITY: "sha512-ours",
    PUBLISHED_BEFORE: "false",
    NPM_CLI: "11.19.1",
    ON_NPM: "",
    AFTER: "",
    REGISTRY: "up",
    PUBLISH_EXIT: "0",
    ...env,
  });

describe("publishing on npm, run as written", () => {
  it("publishes a version npm does not have, once, with provenance", () => {
    const run = publish();
    expect(run.status).toBe(0);
    expect(run.calls).toEqual([
      "in TEMP/npm-package: publish TEMP/npm-package/example-2026.105.518.tgz --provenance --access public --ignore-scripts --registry https://registry.npmjs.org",
    ]);
  });

  it("publishes nothing when the version is there: this run's own, or one from before it", () => {
    const own = publish({ ON_NPM: "sha512-ours" });
    expect(own).toMatchObject({ status: 0, calls: [] });
    const before = publish({ ON_NPM: "sha512-theirs", PUBLISHED_BEFORE: "true" });
    expect(before).toMatchObject({ status: 0, calls: [] });
  });

  it("stops when somebody else's package took the version while the run went on", () => {
    const run = publish({ ON_NPM: "sha512-theirs" });
    expect(run).toMatchObject({ status: 1, calls: [] });
    expect(run.log).toContain("is not the package this run made");
  });

  it("stops, and does not publish blindly, when the registry can't be asked", () => {
    expect(publish({ REGISTRY: "down" })).toMatchObject({ status: 1, calls: [] });
  });

  it("asks the registry again when npm reports a failure", () => {
    const lost = publish({ PUBLISH_EXIT: "1", AFTER: "sha512-ours" });
    expect(lost.status).toBe(0);
    expect(lost.log).toContain("::warning::npm reported a failure");
    const refused = publish({ PUBLISH_EXIT: "1" });
    expect(refused.status).toBe(1);
    expect(refused.log).toContain("Trusted Publisher");
    expect(refused.calls).toHaveLength(1);
  });

  it("needs an npm that knows Trusted Publishing", () => {
    for (const version of ["10.9.9", "11.4.2", "11.5.0"]) {
      expect(publish({ NPM_CLI: version })).toMatchObject({ status: 1, calls: [] });
    }
    for (const version of ["11.5.1", "11.6.0", "12.0.0"]) {
      expect(publish({ NPM_CLI: version }).status).toBe(0);
    }
  });
});

const hasJq = spawnSync("jq", ["--version"]).status === 0;
const GH = `
gh() {
  if [ "$1 $2" = "release view" ]; then
    while [ "$1" != --jq ]; do shift; done
    printf '%s' "$RELEASE" | jq -r "$2"
  else echo "$*" >> "$CALLS"; fi
}`;
const FOLDER = "TEMP/release-files";
const FILES = ["App-x64.dmg", "App.exe", "latest-mac.yml", "latest.yml"];
const attach = (release) =>
  runStep(
    "Attach the installers, then the update files",
    GH,
    { TAG: "v1", GITHUB_REPOSITORY: "example/app", RELEASE: JSON.stringify(release) },
    FILES,
  );

describe.skipIf(!hasJq)("attaching the installers, run as written", () => {
  it("fills a draft, the update files last, replacing what an earlier attempt left", () => {
    const run = attach({ isDraft: true, assets: [{ name: "App.exe" }] });
    expect(run.status).toBe(0);
    expect(run.calls).toEqual([
      `release upload v1 ${FOLDER}/App-x64.dmg ${FOLDER}/App.exe --repo example/app --clobber`,
      `release upload v1 ${FOLDER}/latest-mac.yml ${FOLDER}/latest.yml --repo example/app --clobber`,
    ]);
  });

  it("adds only what is missing to a release that is published", () => {
    const some = attach({ isDraft: false, assets: [{ name: "App.exe" }, { name: "latest.yml" }] });
    expect(some.calls).toEqual([
      `release upload v1 ${FOLDER}/App-x64.dmg --repo example/app --clobber`,
      `release upload v1 ${FOLDER}/latest-mac.yml --repo example/app --clobber`,
    ]);
    const complete = attach({ isDraft: false, assets: FILES.map((name) => ({ name })) });
    expect(complete).toMatchObject({ status: 0, calls: [] });
  });
});
