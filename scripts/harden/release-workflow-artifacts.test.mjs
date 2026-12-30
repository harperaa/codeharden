// How the jobs of the Release CodeHarden workflow take what another job made: into a folder of
// its own in the runner's temp folder, never the workspace, and only the files expected by name
// go on to a second folder, which is what the signing, npm and the release then work with. The
// steps run as they are written, with `gh run download` replaced by a function that leaves the
// files a test names, planted ones included.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobs, stepScript, workflowEnv, workflowFile } from "./test-support/workflow.mjs";

const workflow = workflowFile("harden-release.yml");
const all = jobs(workflow);
const COMMIT = "a".repeat(40);

// `gh run download … --dir <dir>` moves the prepared artifact there; `gh api` answers with the
// tag's commit, or with a file's text.
const GH = `
gh() {
  if [ "$1 $2" = "run download" ]; then
    while [ "$1" != --dir ]; do shift; done
    mv "$ARTIFACT" "$2"
  else
    echo "$COMMIT"
  fi
}`;

/** Runs a step on an artifact with `files` (name to content, or `{ linkTo }`). */
function runStep(name, files, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-artifact-step-"));
  const temp = join(dir, "temp");
  const work = join(dir, "work");
  const artifact = join(dir, "artifact");
  try {
    for (const folder of [temp, artifact, join(work, "apps/desktop/scripts")]) {
      mkdirSync(folder, { recursive: true });
    }
    for (const [path, content] of Object.entries(files)) {
      const at = join(artifact, path);
      mkdirSync(dirname(at), { recursive: true });
      if (content.linkTo) symlinkSync(content.linkTo, at);
      else writeFileSync(at, content);
    }
    const result = spawnSync("bash", ["-c", `${GH}\n${stepScript(workflow, name)}`], {
      cwd: work,
      encoding: "utf8",
      env: {
        ...workflowEnv(workflow),
        PATH: process.env.PATH,
        RUNNER_TEMP: temp,
        ARTIFACT: artifact,
        COMMIT,
        CHECKED: COMMIT,
        TAG: "v1",
        GITHUB_SHA: COMMIT,
        GITHUB_RUN_ID: "42",
        GITHUB_REPOSITORY: "example/app",
        ...env,
      },
    });
    const list = (folder) =>
      existsSync(join(temp, folder)) ? readdirSync(join(temp, folder)).sort() : null;
    return {
      status: result.status,
      log: result.stdout + result.stderr,
      folder: Object.fromEntries(
        ["npm-package", "mac-app-unsigned", "mac-app-signed", "release-files"].map((folder) => [
          folder,
          list(folder),
        ]),
      ),
      workspace: readdirSync(work),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("where the release workflow puts what another job made", () => {
  it("downloads outside the workspace, in the four jobs that need it and no other", () => {
    expect(workflow).not.toContain("actions/download-artifact");
    const downloads = Object.entries(all).flatMap(([job, text]) =>
      [...text.matchAll(/gh run download .*--dir (.+)$/gm)].map((m) => [job, m[1]]),
    );
    expect(downloads).toEqual(
      ["sign", "pack-mac", "publish-npm", "release"].map((job) => [job, '"$RUNNER_TEMP/download"']),
    );
    expect(workflow.match(/gh run download/g)).toHaveLength(downloads.length);
  });

  it("unpacks nothing outside the temp folder, written the way CodeQL reads it", () => {
    // CodeQL's rule (actions/artifact-poisoning) takes the folder from `tar -C` or `unzip -d`,
    // and accepts one that starts with `$RUNNER_TEMP`, without braces.
    const commands = [...workflow.matchAll(/^.*?(?:^|[\s(])((?:tar|unzip) .*)$/gm)].map(
      (m) => m[1],
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(/^tar -C "\$RUNNER_TEMP\/npm-package" /);
  });
});

const hasJq = spawnSync("jq", ["--version"]).status === 0;

/** A real .tgz with a package.json that names `name` and `version`. */
function tarball(name, version) {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-tarball-"));
  try {
    mkdirSync(join(dir, "package"));
    writeFileSync(join(dir, "package/package.json"), JSON.stringify({ name, version }));
    spawnSync("tar", ["-czf", "made.tgz", "package"], { cwd: dir });
    return readFileSync(join(dir, "made.tgz"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** `files` (name to content) as `shasum -a 256` lists them, which is what the jobs hand on. */
const sums = (files) =>
  Object.entries(files)
    .map(([name, text]) => `${createHash("sha256").update(text).digest("hex")}  ${name}`)
    .join("\n");
const integrity = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

describe.skipIf(!hasJq)("taking the npm package, run as written", () => {
  const FILE = "example-2026.105.518.tgz";
  const packed = tarball("example", "2026.105.518");
  const take = (files, env = {}) =>
    runStep("Get the package and check it is the one that was packed", files, {
      PACKAGE: "example",
      NPM_VERSION: "2026.105.518",
      FILE,
      INTEGRITY: integrity(packed),
      ...env,
    });

  it("moves the checked file alone into the folder npm runs in", () => {
    const run = take({
      [FILE]: packed,
      ".npmrc": "registry=https://registry.invalid",
      "package.json": "{}",
      "node_modules/x/index.js": "",
    });
    expect(run.status, run.log).toBe(0);
    expect(run.folder["npm-package"]).toEqual([FILE]);
    expect(run.workspace).toEqual(["apps"]);
  });

  it("takes a scoped package by the name npm gives its file", () => {
    const scoped = tarball("@example/app", "2026.105.518");
    const file = "example-app-2026.105.518.tgz";
    const env = { PACKAGE: "@example/app", FILE: file, INTEGRITY: integrity(scoped) };
    expect(take({ [file]: scoped }, env).folder["npm-package"]).toEqual([file]);
  });

  it("refuses a file name that is not plain or not this package's, before it is used", () => {
    for (const file of [
      "",
      `../${FILE}`,
      `/tmp/${FILE}`,
      `sub/${FILE}`,
      `--registry=x-1.2.3.tgz`,
      "example-2026.105.519.tgz",
      "other-2026.105.518.tgz",
      `${FILE}\nx`,
    ]) {
      const run = take({ [FILE]: packed }, { FILE: file });
      expect(run.status, file).toBe(1);
      expect(run.log).toContain("does not have the name of example@2026.105.518");
      expect(run.folder["npm-package"]).toBeNull();
    }
  });

  it("stops on a tag that was moved, although the package is the right one", () => {
    const run = take({ [FILE]: packed }, { CHECKED: "b".repeat(40) });
    expect(run).toMatchObject({ status: 1, folder: { "npm-package": null } });
    expect(run.log).toContain("was moved while this run was building");
  });

  it("refuses another package, a link and a missing file", () => {
    const other = tarball("other", "2026.105.518");
    expect(take({ [FILE]: other }).log).toContain("is not the one this run packed");
    expect(take({ [FILE]: { linkTo: "/etc/hosts" } }).log).toContain("has no file");
    expect(take({ "x.tgz": packed }).log).toContain("has no file");
    const renamed = take({ [FILE]: other }, { INTEGRITY: integrity(other) });
    expect(renamed.log).toContain("The package says it is other@2026.105.518");
    for (const files of [{ [FILE]: other }, { [FILE]: { linkTo: "/etc/hosts" } }, { x: "" }]) {
      expect(take(files)).toMatchObject({ status: 1, folder: { "npm-package": null } });
    }
  });
});

describe("taking the macOS app, run as written", () => {
  const APP = { "arm64.zip": "a", "x64.zip": "x", "stage-package.json": "{}" };
  const PLANTED = { ".npmrc": "", "package.json": "{}", "mac-sign.mjs": "planted" };
  const SIGN = "Get the app and the signing script";
  const PACK = "Get the app and the packing script";

  it("passes on the three files the build made, for signing and for packing", () => {
    for (const [step, env, folder] of [
      [SIGN, {}, "mac-app-unsigned"],
      [PACK, { DRY_RUN: "true" }, "mac-app-unsigned"],
      [PACK, { DRY_RUN: "false" }, "mac-app-signed"],
    ]) {
      const run = runStep(step, { ...APP, ...PLANTED }, { SUMS: sums(APP), ...env });
      expect(run.status, run.log).toBe(0);
      expect(run.folder[folder]).toEqual(["arm64.zip", "stage-package.json", "x64.zip"]);
      expect(run.workspace).toEqual(["apps"]);
    }
  });

  it("stops on a file that is not the one the job before made, and without its SHA-256", () => {
    for (const step of [SIGN, PACK]) {
      const env = { DRY_RUN: "false", SUMS: sums(APP) };
      for (const name of Object.keys(APP)) {
        const run = runStep(step, { ...APP, [name]: "other" }, env);
        expect(run.status, name).toBe(1);
        expect(run.log).toContain(`${name} is not the file this run`);
      }
      const { "x64.zip": _, ...some } = APP;
      for (const known of ["", sums(some)]) {
        expect(runStep(step, APP, { ...env, SUMS: known }).status).toBe(1);
      }
    }
  });

  it("stops on a missing file and on a link", () => {
    const { "x64.zip": _, ...missing } = APP;
    for (const files of [missing, { ...APP, "x64.zip": { linkTo: "/etc/hosts" } }]) {
      for (const step of [SIGN, PACK]) {
        const run = runStep(step, files, { DRY_RUN: "false", SUMS: sums(APP) });
        expect(run.status).toBe(1);
        expect(run.log).toContain("has no file x64.zip");
      }
    }
  });

  it("signs with the script it read itself, not with one from the download", () => {
    const sign = stepScript(workflow, "Sign and notarize");
    expect(sign).toContain('node "$RUNNER_TEMP/mac-sign.mjs"');
    expect(sign).not.toContain("download");
  });
});

describe("handing on the SHA-256 of what a job made", () => {
  it("is an output of the job that made it, read by the job that takes it", () => {
    for (const [job, line] of [
      ["build", "windows: $E{{ steps.files.outputs.sums_Windows }}"],
      ["build", "linux: $E{{ steps.files.outputs.sums_Linux }}"],
      ["build", "mac_app: $E{{ steps.mac-app.outputs.sums }}"],
      ["sign", "SUMS: $E{{ needs.build.outputs.mac_app }}"],
      ["sign", "mac_app: $E{{ steps.sign.outputs.sums }}"],
      [
        "pack-mac",
        "SUMS: $E{{ inputs.dry-run && needs.build.outputs.mac_app || needs.sign.outputs.mac_app }}",
      ],
      ["pack-mac", "installers: $E{{ steps.files.outputs.sums }}"],
      ["lists", "WINDOWS: $E{{ needs.build.outputs.windows }}"],
      ["lists", "LINUX: $E{{ needs.build.outputs.linux }}"],
      ["lists", "MACOS: $E{{ needs.pack-mac.outputs.installers }}"],
      ["release", "WINDOWS: $E{{ needs.build.outputs.windows }}"],
      ["release", "LINUX: $E{{ needs.build.outputs.linux }}"],
      ["release", "MACOS: $E{{ needs.pack-mac.outputs.installers }}"],
    ]) {
      expect(all[job]).toContain(` ${line.replace("$E", "$")}\n`);
    }
  });

  // The Linux runner has it; a Mac may not.
  it.skipIf(spawnSync("sha256sum", ["--version"]).status !== 0)(
    "lists each file the way the release job reads it",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "codeharden-collect-step-"));
      try {
        const release = join(dir, "apps/desktop/release");
        mkdirSync(release, { recursive: true });
        const made = { "App-1.2.3-x86_64.AppImage": "l", "latest-linux.yml": "version: 1.2.3\n" };
        for (const [name, text] of Object.entries(made)) writeFileSync(join(release, name), text);
        const output = join(dir, "output");
        const script = stepScript(all.build, "Collect the release files");
        const env = { NPM_VERSION: "1.2.3", RUNNER_OS: "Linux", RUNNER_TEMP: dir };
        const run = spawnSync("bash", ["-c", script], {
          cwd: dir,
          encoding: "utf8",
          env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env },
        });
        expect(run.status, run.stderr).toBe(0);
        expect(readFileSync(output, "utf8")).toContain(
          `sums_Linux<<END_OF_SUMS\n${sums(made)}\nEND_OF_SUMS\n`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("taking the installers, run as written", () => {
  /** The SHA-256 lists of the three systems in `files` (`desktop-<system>/<name>` to content). */
  const lists = (files) => {
    const of = (folder) =>
      sums(
        Object.fromEntries(
          Object.entries(files)
            .filter(([path]) => path.startsWith(`${folder}/`))
            .map(([path, text]) => [path.slice(folder.length + 1), text]),
        ),
      );
    return {
      WINDOWS: of("desktop-windows-latest"),
      MACOS: of("desktop-macos-latest"),
      LINUX: of("desktop-ubuntu-latest"),
    };
  };
  const take = (files, known = MADE) =>
    runStep("Download the installers of this run", files, {
      NPM_VERSION: "1.2.3",
      ...lists(known),
    });
  const MADE = {
    "desktop-windows-latest/App-Setup-1.2.3.exe": "w",
    "desktop-windows-latest/App-Setup-1.2.3.exe.blockmap": "w",
    "desktop-windows-latest/latest.yml": "w",
    "desktop-macos-latest/App-1.2.3-arm64.dmg": "m",
    "desktop-macos-latest/App-1.2.3-arm64.zip": "m",
    "desktop-macos-latest/latest-mac.yml": "m",
    "desktop-ubuntu-latest/App-1.2.3-x86_64.AppImage": "l",
    "desktop-ubuntu-latest/app_1.2.3_amd64.deb": "l",
    "desktop-ubuntu-latest/latest-linux.yml": "l",
  };

  it("collects every system's installers and update files", () => {
    const run = take(MADE);
    expect(run.status, run.log).toBe(0);
    expect(run.folder["release-files"]).toEqual(
      Object.keys(MADE)
        .map((path) => path.split("/")[1])
        .sort(),
    );
    expect(run.workspace).toEqual(["apps"]);
  });

  it("stops on a changed file, a missing one, a link and one its job did not name", () => {
    // One file of each system: every one goes through the same lines.
    for (const path of [
      "desktop-windows-latest/latest.yml",
      "desktop-macos-latest/App-1.2.3-arm64.zip",
      "desktop-ubuntu-latest/app_1.2.3_amd64.deb",
    ]) {
      const name = path.split("/")[1];
      const changed = take({ ...MADE, [path]: "other" });
      expect(changed.status, path).toBe(1);
      expect(changed.log).toContain(`${name} is not the file this run built`);
      const { [path]: _, ...rest } = MADE;
      expect(take(rest).log).toContain(`has no file ${name}`);
      expect(take({ ...MADE, [path]: { linkTo: "/etc/hosts" } }).log).toContain("has no file");
    }
    for (const name of ["x.deb", ".npmrc", "latest.yml"]) {
      const more = take({ ...MADE, [`desktop-ubuntu-latest/${name}`]: "" });
      expect(more.status, name).toBe(1);
      expect(more.log).toContain("holds more than the files its job named");
    }
    // Nothing named at all is not "nothing to check".
    expect(take(MADE, {}).status).toBe(1);
  });

  it("stops on a name this version's installers don't have, even when its job named it", () => {
    for (const path of [
      "desktop-windows-latest/--Setup-1.2.3.exe",
      "desktop-windows-latest/App#x-Setup-1.2.3.exe",
      "desktop-windows-latest/a b-Setup-1.2.3.exe",
      "desktop-windows-latest/App-Setup-1.2.4.exe",
      "desktop-windows-latest/App-Setup-1x2.3.exe",
      "desktop-windows-latest/App-1.2.3-arm64.dmg",
      "desktop-macos-latest/latest.yml",
      "desktop-ubuntu-latest/run.sh",
      "desktop-ubuntu-latest/other.yml",
    ]) {
      const files = { ...MADE, [path]: "x" };
      const run = take(files, files);
      expect(run.status, path).toBe(1);
      expect(run.log).toContain("not one of its installers or update files");
    }
  });
});
