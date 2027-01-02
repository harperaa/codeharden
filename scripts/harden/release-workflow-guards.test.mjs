// What makes the Release CodeHarden workflow stop, run as it is written there with `gh`, `git`,
// `node`, `npm` and `pnpm` replaced: a tag that was moved, a check that failed, a file that is
// missing, a newer release that is out. A workflow in which one of these no longer stops the job
// still looks right when it is read, so each is run. What the jobs with a secret may execute is
// held to a list.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  D,
  jobs,
  runBlocks,
  stepScript,
  workflowEnv,
  workflowFile,
} from "./test-support/workflow.mjs";

const workflow = workflowFile("harden-release.yml");
const all = jobs(workflow);
const CHECKED = "a".repeat(40);
const MOVED = "b".repeat(40);

// `gh` prints ANSWER, or fails with FAILURE as GitHub's CLI reports it; the others end with the
// status a test gives them.
const STUBS = `
gh() {
  if [ -n "$FAILURE" ]; then echo '{"message":"from GitHub"}'; echo "gh: $FAILURE" >&2; return 1; fi
  printf '%s\\n' "$ANSWER"
}
git() { [ "$*" = "rev-parse HEAD" ] && echo "$ANSWER"; }
node() { echo "node $*"; return "$STATUS"; }
pnpm() { echo "pnpm $*"; return "$STATUS"; }
npm() { echo "$ANSWER"; return "$STATUS"; }
sleep() { :; }`;

/** Runs the step `name` of `job`; `files` are what the job collected for the release. */
function runStep(job, name, env = {}, files = []) {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-guard-step-"));
  try {
    mkdirSync(join(dir, "release-files"));
    for (const file of files) writeFileSync(join(dir, "release-files", file), "");
    const result = spawnSync("bash", ["-c", `${STUBS}\n${stepScript(all[job], name)}`], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...workflowEnv(workflow),
        PATH: process.env.PATH,
        RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        GITHUB_REPOSITORY: "example/app",
        GITHUB_SHA: CHECKED,
        TAG: "v2026.0105.0518",
        PACKAGE: "example",
        NPM_VERSION: "2026.105.518",
        CHECKED,
        ANSWER: "",
        FAILURE: "",
        STATUS: "0",
        ...env,
      },
    });
    return { status: result.status, log: result.stdout + result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the release job, before it touches anything", () => {
  const STEP = "Check that no newer release is out";
  const latest = (env) => runStep("release", STEP, env);

  it("is the first thing the job does", () => {
    expect(/^ {6}- (.+)$/m.exec(all.release)[1]).toBe(`name: ${STEP}`);
  });

  it("goes on when the latest release is older, this one, or there is none", () => {
    for (const tag of ["v2026.0105.0517", "v2026.0104.2359", "v2025.1231.2359"]) {
      expect(latest({ ANSWER: tag }).status, tag).toBe(0);
    }
    expect(latest({ ANSWER: "v2026.0105.0518" }).status).toBe(0);
    const none = latest({ FAILURE: "Not Found (HTTP 404)" });
    expect(none.status).toBe(0);
    expect(none.log).toContain("none yet");
  });

  it("stops when a newer one is out", () => {
    for (const tag of [
      "v2026.0105.0519",
      "v2026.0106.0000",
      "v2026.1230.1149",
      "v2027.0101.0000",
    ]) {
      const run = latest({ ANSWER: tag });
      expect(run.status, tag).toBe(1);
      expect(run.log).toContain(`::error::${tag} is out and newer than v2026.0105.0518`);
    }
  });

  it("stops when GitHub can't say", () => {
    for (const failure of [
      "Bad credentials (HTTP 401)",
      "API rate limit exceeded (HTTP 403)",
      "Bad Gateway (HTTP 502)",
      "error connecting to api.github.com",
    ]) {
      const run = latest({ FAILURE: failure });
      expect(run.status, failure).toBe(1);
      expect(run.log).toContain("could not say which release is the latest");
    }
    expect(latest({ ANSWER: "" }).status).toBe(1);
  });
});

describe("a tag that was moved while the run went on", () => {
  it("stops every job that checks the tag out, before its code runs", () => {
    const step = "Check that the tag still names the commit that was checked";
    const jobsWithCheckout = Object.keys(all).filter((job) => /actions\/checkout@/.test(all[job]));
    // `verify` looks at what is published already; it hands nothing on.
    expect(jobsWithCheckout).toEqual(["unit", "package", "build", "pack-mac", "verify"]);
    for (const job of jobsWithCheckout.filter((name) => name !== "verify")) {
      expect(runStep(job, step, { ANSWER: CHECKED }).status, job).toBe(0);
      const moved = runStep(job, step, { ANSWER: MOVED });
      expect(moved.status, job).toBe(1);
      expect(moved.log).toContain("The tag was moved after it was checked");
    }
  });

  it("stops the publish on npm and the GitHub release", () => {
    const npm = "Get the package and check it is the one that was packed";
    const published = runStep("publish-npm", npm, { ANSWER: MOVED });
    expect(published.status).toBe(1);
    expect(published.log).toContain("was moved while this run was building");
    const step = "Check that the tag still names the commit that was built";
    expect(runStep("release", step, { ANSWER: CHECKED }).status).toBe(0);
    const released = runStep("release", step, { ANSWER: MOVED });
    expect(released.status).toBe(1);
    expect(released.log).toContain("was moved while this run was building");
    for (const [job, name] of [
      ["publish-npm", npm],
      ["release", step],
    ]) {
      expect(runStep(job, name, { FAILURE: "Bad Gateway (HTTP 502)" }).status).toBe(1);
    }
  });
});

describe("the ruleset for release tags, which the owner sets once", () => {
  it("lets nobody move or delete one, and does not stop a release from making one", () => {
    const file = new URL("./release-tags-ruleset.json", import.meta.url);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      target: "tag",
      enforcement: "active",
      bypass_actors: [],
      conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
      rules: [{ type: "update" }, { type: "deletion" }],
    });
    // release.sh only ever adds a tag to the remote.
    const release = readFileSync(new URL("./release.sh", import.meta.url), "utf8");
    expect(release.match(/^\s*git push .*$/gm)).toEqual([
      `  git push --atomic "$REMOTE" "HEAD:refs/heads/${D}{TARGET_BRANCH}" "refs/tags/${D}{tag}"`,
    ]);
  });
});

describe("a check that failed", () => {
  it("fails its job: the gate, and the unit tests", () => {
    for (const [job, step, command] of [
      ["check", "Check that the version is still to be published", "release-gate.mjs version"],
      ["tests", "CI, CodeQL and the end-to-end run passed", "release-gate.mjs tests"],
      ["unit", "Run the unit tests", "pnpm test --shard=2/3"],
    ]) {
      const passed = runStep(job, step, { SHARD: "2/3" });
      expect(passed.status, step).toBe(0);
      expect(passed.log).toContain(command);
      expect(runStep(job, step, { SHARD: "2/3", STATUS: "1" }).status, step).toBe(1);
      if (job === "unit") continue;
      // Without the gate there is no verdict.
      expect(runStep(job, step, { FAILURE: "Not Found (HTTP 404)" }).status, step).toBe(1);
    }
  });

  it("is never told to be ignored, or skipped", () => {
    expect(workflow).not.toContain("continue-on-error");
    // The conditions of single steps: none in a job that decides, signs or publishes, but the
    // dry run's report.
    const conditions = Object.entries(all).flatMap(([job, text]) =>
      [...text.matchAll(/^ {8}if: (.+)$/gm)].map((m) => `${job}: ${m[1]}`),
    );
    expect(conditions).toEqual([
      `check: ${D}{{ inputs.dry-run }}`,
      "build: runner.os != 'macOS'",
      "build: runner.os == 'macOS'",
      "build: runner.os == 'macOS'",
      "build: runner.os == 'Linux'",
      "build: runner.os == 'Windows'",
      "build: runner.os != 'macOS'",
      "build: runner.os != 'macOS'",
      `pack-mac: ${D}{{ inputs.dry-run }}`,
    ]);
  });

  it("covers the released code: every test, in as many parts as there are machines", () => {
    expect(all.unit).toContain("shard: [1, 2, 3]");
    expect(all.unit).toContain(`SHARD: ${D}{{ matrix.shard }}/${D}{{ strategy.job-total }}`);
    expect(all.unit).toContain("fail-fast: false");
  });
});

describe("a file that is missing from the release", () => {
  const FILES = [
    "App-Setup-1.2.3.exe",
    "latest.yml",
    "App-1.2.3-arm64.dmg",
    "App-1.2.3-x64.dmg",
    "App-1.2.3-arm64.zip",
    "App-1.2.3-x64.zip",
    "latest-mac.yml",
    "App-1.2.3-x86_64.AppImage",
    "app_1.2.3_amd64.deb",
    "latest-linux.yml",
  ];
  const look = (files) =>
    runStep("release", "Check that every system's files are there", {}, files);

  it("stops the job, whichever it is", () => {
    expect(look(FILES).status).toBe(0);
    for (const file of FILES) {
      const run = look(FILES.filter((name) => name !== file));
      expect(run.status, file).toBe(1);
      expect(run.log).toContain("::error::missing:");
    }
    expect(look([]).status).toBe(1);
  });
});

describe("the lists of installers, before npm is published", () => {
  const HASH = "0".repeat(64);
  const V = "2026.105.518";
  const LISTS = {
    WINDOWS: [`App-Setup-${V}.exe`, `App-Setup-${V}.exe.blockmap`, "latest.yml"],
    MACOS: [
      ...["arm64", "x64"].flatMap((arch) => [`App-${V}-${arch}.dmg`, `App-${V}-${arch}.zip`]),
      `App-${V}-arm64.zip.blockmap`,
      "latest-mac.yml",
    ],
    LINUX: [`App-${V}-x86_64.AppImage`, `app_${V}_amd64.deb`, "latest-linux.yml"],
  };
  const text = (names) => names.map((name) => `${HASH}  ${name}`).join("\n");
  const good = Object.fromEntries(Object.entries(LISTS).map(([k, names]) => [k, text(names)]));
  const look = (env = {}) =>
    runStep("lists", "Every system's list is there, well formed and complete", { ...good, ...env });

  it("pass when every system's is there", () => {
    const run = look();
    expect(run.status, run.log).toBe(0);
    expect(run.log).toBe("Windows: 3 files\nmacOS: 6 files\nLinux: 3 files\n");
  });

  it("stop when one is empty, or a file is missing from it", () => {
    for (const [system, names] of Object.entries(LISTS)) {
      const empty = look({ [system]: "" });
      expect(empty.status, system).toBe(1);
      expect(empty.log).toContain("is empty. Nothing was published.");
      for (const name of names.filter((other) => !other.endsWith(".blockmap"))) {
        const run = look({ [system]: text(names.filter((other) => other !== name)) });
        expect(run.status, name).toBe(1);
        expect(run.log).toContain("has no file that ends in");
      }
    }
  });

  it("stop on a line that is no SHA-256 with a name of this version, and on a name twice", () => {
    for (const [system, names] of Object.entries(LISTS)) {
      for (const line of [
        "",
        names[0],
        `${HASH.slice(1)}  ${names[0]}`,
        `${HASH} ${names[0]}`,
        `${"G".repeat(64)}  ${names[0]}`,
        `${HASH}  ../${names[0]}`,
        `${HASH}  ${names[0].replace(V, "2026.105.519")}`,
        `${HASH}  run.sh`,
      ]) {
        const run = look({ [system]: `${line}\n${good[system]}` });
        expect(run.status, `${system}: ${line}`).toBe(1);
        expect(run.log).toContain("has a line that is not a SHA-256");
      }
      const twice = look({ [system]: `${good[system]}\n${"1".repeat(64)}  ${names[0]}` });
      expect(twice.status, system).toBe(1);
      expect(twice.log).toContain("names a file twice");
    }
  });
});

describe("the last job, which looks at what was published", () => {
  const VERSION = "2026.0105.0518";
  const look = (step, env) => runStep("verify", step, { VERSION, ...env });

  it("fails when npm's latest is not this version, or it doesn't install", () => {
    const step = "npm's latest is this version, installs and runs";
    const passed = look(step);
    expect(passed.status).toBe(0);
    // Without `--no-expect-latest`, which would leave the question of npm's latest out.
    expect(passed.log).toBe(
      `node scripts/harden/npm-verify.mjs --version ${VERSION} --retries 40 --retry-delay 15\n`,
    );
    expect(look(step, { STATUS: "1" }).status).toBe(1);
  });

  it("fails when npx doesn't start it", () => {
    const passed = look("npx starts it", { ANSWER: 'echo "start $*"' });
    expect(passed.status).toBe(0);
    expect(passed.log).toBe(`start example@2026.105.518 example ${VERSION}\n`);
    expect(look("npx starts it", { ANSWER: "exit 1" }).status).toBe(1);
    expect(look("npx starts it", { FAILURE: "Bad Gateway (HTTP 502)" }).status).toBe(1);
  });

  it("fails when GitHub's latest release is another one", () => {
    const step = "GitHub's latest release is this one";
    expect(look(step, { ANSWER: "v2026.0105.0518" }).status).toBe(0);
    const other = look(step, { ANSWER: "v2026.0104.0518" });
    expect(other.status).toBe(1);
    expect(other.log).toContain("GitHub's latest release is v2026.0104.0518");
    expect(look(step, { FAILURE: "Bad Gateway (HTTP 502)" }).status).toBe(1);
  });

  it("fails when the installers are not the ones the update files name", () => {
    const step = "The installers people download are the ones the update files name";
    const passed = look(step);
    expect(passed.status).toBe(0);
    expect(passed.log).toMatch(/^node \S+\/release-verify-files\.mjs\n$/);
    expect(look(step, { STATUS: "1" }).status).toBe(1);
    expect(look(step, { FAILURE: "Not Found (HTTP 404)" }).status).toBe(1);
  });
});

describe("the package's provenance", () => {
  const look = (env) => runStep("verify", "npm shows where the package was built", env);

  it("is required when this run published the package, and only missed otherwise", () => {
    const there = { ANSWER: "https://slsa.dev/provenance/v1" };
    expect(look({ ...there, PUBLISHED_BEFORE: "false" }).status).toBe(0);
    for (const before of ["false", ""]) {
      const run = look({ PUBLISHED_BEFORE: before });
      expect(run.status).toBe(1);
      expect(run.log).toContain("shows no provenance");
    }
    const byHand = look({ PUBLISHED_BEFORE: "true" });
    expect(byHand.status).toBe(0);
    expect(byHand.log).toContain("::warning::");
    expect(look({ STATUS: "1", PUBLISHED_BEFORE: "true" }).status).toBe(1);
  });
});

describe("what the jobs with a secret or a right to publish execute", () => {
  /** Lines that start an interpreter or a script, or fetch a repository. */
  const RUNS =
    /(?:^|[\s(;&|!])(?:node|bash|sh|zsh|python3?|ruby|perl|npx|npm|pnpm|yarn|make|source|eval|git|\.)\s|(?:^|[(;&|!]\s*)(?:"?\$\{?\w+\}?|\.{1,2}|)\/\w|tarball|zipball/;
  /** A comment, or a message that runs nothing itself. */
  const SAYS = /^(?:#|(?:echo|printf) (?!.*(?:\||\$\()))/;
  const executed = (job) =>
    runBlocks(all[job])
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !SAYS.test(line) && RUNS.test(line));
  const uses = (job) => [...all[job].matchAll(/uses: ([^@]+)@/g)].map((m) => m[1]);
  const CODE = 'APPROVALS="$approvals" OWNER="$GITHUB_REPOSITORY_OWNER" node "$checker"';

  it("is one script each, read from the run's own commit, and nothing from a checkout", () => {
    expect(executed("sign")).toEqual([CODE, 'node "$RUNNER_TEMP/mac-sign.mjs" "$' + '{args[@]}"']);
    expect(uses("sign")).toEqual(["actions/upload-artifact"]);
    expect(executed("release")).toEqual([]);
    expect(uses("release")).toEqual([]);
    const publish = executed("publish-npm");
    expect(publish[0]).toBe(CODE);
    // npm itself: its version (twice, the second time in a message), what the registry has, and
    // the publish.
    expect(publish.slice(1).map((line) => /npm ([a-z-]+)/.exec(line)?.[1])).toEqual([
      ...["--version", "--version"],
      ...["view", "publish"],
    ]);
    expect(uses("publish-npm")).toEqual(["actions/setup-node"]);
  });

  it("comes from the commit the run was started on, the entitlements alone from the release's", () => {
    const files = [...all.sign.matchAll(/^ +file (\S+) "(\S+)" "(\S+)"$/gm)].map((m) => m.slice(1));
    expect(files).toEqual([
      ["scripts/harden/mac-sign.mjs", "$GITHUB_SHA", "$RUNNER_TEMP/mac-sign.mjs"],
      [
        "scripts/harden/apple-developer-id-ca.pem",
        "$GITHUB_SHA",
        "$RUNNER_TEMP/apple-developer-id-ca.pem",
      ],
      [
        "apps/desktop/build/entitlements.mac.plist",
        "$COMMIT",
        "$RUNNER_TEMP/entitlements.mac.plist",
      ],
    ]);
  });
});
