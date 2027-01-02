// The Release CodeHarden workflow's safety rules, read from the file as written: it only runs
// when it is started for a tag; a job that is given a secret or may publish runs no code of the
// repository, sits in the environment `release` and needs every automatic check; a dry run
// reaches none of them; and npm's trust in the workflow (its file name, its environment, the
// one job with an OpenID Connect token) is what the owner registered on npmjs.com.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  D,
  jobs,
  permissions,
  runBlocks,
  stepScript,
  triggers,
  workflowFile,
} from "./test-support/workflow.mjs";

const NAME = "harden-release.yml";
const workflow = workflowFile(NAME);
const all = jobs(workflow);
const APPLE = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
];

/** The value of a job's own key (`    key: value`), as written. */
const key = (job, name) => new RegExp(`^ {4}${name}: (.+)$`, "m").exec(all[job])?.[1];
const needs = (job) => (key(job, "needs") ?? "").replace(/[[\]]/g, "").split(", ").filter(Boolean);
const secretsIn = (text) => [...text.matchAll(/\bsecrets\.([A-Z_]+)/g)].map((m) => m[1]);
/** What can bring the repository's or a dependency's code into a job. */
const RUNS_REPOSITORY_CODE =
  /actions\/checkout|pnpm |npm (?:ci|install)|npx |scripts\/harden\/(?:npm-|publish)/;

describe("the release workflow", () => {
  it("starts only when it is started for a tag, dry by default", () => {
    const on = triggers(workflow);
    expect(on).toContain("workflow_dispatch:");
    expect(on).not.toMatch(
      /^\s+(push|pull_request|pull_request_target|schedule|release|workflow_run|workflow_call):/m,
    );
    expect(on).toMatch(/tag:[\s\S]*?required: true/);
    expect(on).toMatch(/dry-run:[\s\S]*?type: boolean[\s\S]*?default: true/);
    // One at a time, and never cut off in the middle of publishing.
    expect(workflow).toMatch(
      /^concurrency:\n {2}group: harden-release\n {2}cancel-in-progress: false$/m,
    );
  });

  it("replaces the installers' workflow and the by-hand jobs: nothing else signs or publishes", () => {
    const folder = new URL("../../.github/workflows/", import.meta.url);
    expect(existsSync(new URL("harden-desktop.yml", folder))).toBe(false);
    for (const file of readdirSync(folder)) {
      // release.yml is upstream's, disabled here.
      if (file === NAME || file === "release.yml") continue;
      const text = readFileSync(new URL(file, folder), "utf8");
      expect(text, file).not.toMatch(/id-token: write|npm publish|environment: release/);
    }
  });

  it("grants each job what it needs and nothing by default", () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    expect(Object.fromEntries(Object.keys(all).map((job) => [job, permissions(all[job])]))).toEqual(
      {
        check: ["contents: read", "actions: read"],
        // To start the end-to-end run.
        tests: ["contents: read", "actions: write"],
        unit: ["contents: read"],
        package: ["contents: read"],
        build: ["contents: read"],
        sign: ["contents: read", "actions: read"],
        "pack-mac": ["contents: read", "actions: read"],
        // `{}`: it reads two jobs' outputs and asks nobody.
        lists: null,
        "publish-npm": ["contents: read", "actions: read", "id-token: write"],
        release: ["contents: write", "actions: read"],
        verify: ["contents: read"],
      },
    );
    expect(key("lists", "permissions")).toBe("{}");
  });

  it("gives secrets to the two jobs in the environment alone, each only its own", () => {
    const given = Object.fromEntries(
      Object.keys(all)
        .map((job) => [job, secretsIn(all[job])])
        .filter(([, names]) => names.length > 0),
    );
    expect(given).toEqual({
      sign: ["RELEASE_TOTP_SECRET", ...APPLE],
      "publish-npm": ["RELEASE_TOTP_SECRET"],
    });
    for (const job of Object.keys(all)) {
      expect(key(job, "environment"), job).toBe(job in given ? "release" : undefined);
    }
    // No npm token anywhere, and no way to one.
    expect(workflow).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|_authToken|registry-url/);
  });

  it("runs no code of the repository where a secret is or where something is written", () => {
    for (const job of ["check", "tests", "sign", "lists", "publish-npm", "release"]) {
      expect(all[job], job).not.toMatch(RUNS_REPOSITORY_CODE);
    }
    // The single scripts they do run come from the commit the run was started on, which is the
    // default branch, and only the entitlements of the app from the release's own commit.
    for (const job of ["check", "tests", "sign", "publish-npm"]) {
      for (const [, file, ref] of all[job].matchAll(/contents\/(scripts\S+?)\?ref=(\S+?)"/g)) {
        expect(ref, file).toBe(`${D}{GITHUB_SHA}`);
      }
    }
    expect(stepScript(workflow, "Get the app and the signing script")).toContain(
      'file apps/desktop/build/entitlements.mac.plist "$COMMIT"',
    );
  });

  it("signs and publishes only after every automatic check, in this order", () => {
    expect(needs("sign")).toEqual(["check", "tests", "unit", "package", "build"]);
    expect(needs("publish-npm")).toEqual([
      ...["check", "tests", "unit", "package", "build"],
      ...["sign", "pack-mac", "lists"],
    ]);
    expect(needs("lists")).toEqual(["check", "build", "pack-mac"]);
    expect(needs("release")).toEqual(["check", "build", "pack-mac", "publish-npm"]);
    expect(needs("verify")).toEqual(["check", "publish-npm", "release"]);
    // None of them runs after a failure: only `pack-mac` and `lists` have a condition of their
    // own, for the dry run, and they ask for the results they need by name.
    for (const job of ["tests", "sign", "publish-npm", "release", "verify"]) {
      expect(key(job, "if"), job).toBe(`${D}{{ !inputs.dry-run }}`);
    }
    expect(key("pack-mac", "if")).toBe(
      `${D}{{ !cancelled() && needs.build.result == 'success' && (needs.sign.result == 'success' || (inputs.dry-run && needs.sign.result == 'skipped')) }}`,
    );
    expect(key("lists", "if")).toBe(
      `${D}{{ !cancelled() && needs.build.result == 'success' && needs.pack-mac.result == 'success' }}`,
    );
    for (const job of ["check", "unit", "package", "build"]) {
      expect(key(job, "if")).toBeUndefined();
    }
  });

  it("checks the release code first in both jobs of the environment", () => {
    for (const job of ["sign", "publish-npm"]) {
      const first = /^ {6}- (.+)$/m.exec(all[job])[1];
      expect(first).toBe("name: Check the release code in the approval");
      // The key is that step's alone.
      expect(secretsIn(all[job]).filter((name) => name === "RELEASE_TOTP_SECRET")).toHaveLength(1);
    }
  });

  it("publishes with provenance through npm's trust in this file, the package it packed", () => {
    const publish = stepScript(workflow, "Publish, unless the version is there already");
    expect(publish).toContain(
      'npm publish "$RUNNER_TEMP/npm-package/$FILE" --provenance --access public --ignore-scripts --registry "$registry"',
    );
    expect(workflow.match(/^\s+(?:if )?npm publish/gm)).toHaveLength(1);
    // The names registered on npmjs.com are the documented ones.
    const docs = readFileSync(new URL("../../docs/codeharden-release.md", import.meta.url), "utf8");
    expect(docs).toMatch(/Workflow filename \| `harden-release\.yml`/);
    expect(docs).toMatch(/Environment name \| `release`/);
  });

  it("publishes the GitHub release last, the update files after the installers", () => {
    const order = [
      "gh release create",
      'others[@]}" --repo',
      'feeds[@]}" --repo',
      "--draft=false --latest",
    ].map((text) => all.release.indexOf(text));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const job of Object.keys(all)) {
      if (job !== "release") expect(all[job], job).not.toMatch(/gh release (create|upload|edit)/);
    }
  });

  it("builds only the commit that was checked, without keeping the job's credentials", () => {
    for (const job of ["unit", "package", "build", "pack-mac"]) {
      expect(all[job].match(/actions\/checkout/g)).toHaveLength(1);
      expect(all[job]).toContain("persist-credentials: false");
      const steps = [...all[job].matchAll(/^ {6}- (?:name: (.+)|uses: (\S+).*|run: (.+))$/gm)].map(
        (m) => m[1] ?? m[2] ?? m[3],
      );
      expect(steps[0]).toMatch(/^actions\/checkout@/);
      expect(steps[1]).toBe("Check that the tag still names the commit that was checked");
      expect(all[job]).not.toMatch(/--publish (?!never|--dry-run)\S/);
    }
  });

  it("passes inputs and other expressions to scripts through the environment only", () => {
    expect(runBlocks(workflow)).not.toContain("${{");
  });

  it("pins every action to a commit, and restores no cache", () => {
    const uses = [...workflow.matchAll(/uses: (.+)$/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(5);
    for (const action of uses) {
      expect(action).toMatch(/^(actions|pnpm)\/[a-z-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
    expect(workflow).not.toMatch(/actions\/cache|^\s+cache: |restore-keys/m);
    expect(workflow.match(/actions\/setup-node@/g)?.length).toBe(
      workflow.match(/package-manager-cache: false/g)?.length,
    );
  });

  it("keeps what finished jobs made for a run that is continued", () => {
    // A job that runs again uploads the same name again.
    expect(workflow.match(/actions\/upload-artifact@/g)?.length).toBe(
      workflow.match(/overwrite: true/g)?.length,
    );
    // As long as GitHub lets a run be run again.
    expect(new Set(workflow.match(/retention-days: \d+/g))).toEqual(
      new Set(["retention-days: 30"]),
    );
  });

  it("starts the app of every system before it can be published", () => {
    const { build } = all;
    for (const os of ["Linux", "Windows"]) {
      const at = build.indexOf(`- name: Check the ${os} app starts and quits`);
      expect(at).toBeGreaterThan(build.indexOf("- name: Build the installers"));
      expect(at).toBeLessThan(build.indexOf("- name: Upload the installers"));
    }
    const pack = all["pack-mac"];
    expect(pack.indexOf("- name: Check the macOS signatures")).toBeGreaterThan(
      pack.indexOf("- name: Pack the installers"),
    );
    expect(pack.indexOf("- name: Check the macOS signatures")).toBeLessThan(
      pack.indexOf("- name: Upload the installers"),
    );
    // Signed with the Developer ID, the check asks for it, the ticket and Gatekeeper's yes.
    expect(pack).toContain(
      `REQUIRE_DEVELOPER_ID: ${D}{{ needs.sign.outputs.signed_with == 'developer-id' && '1' || '' }}`,
    );
    const check = readFileSync(
      new URL("../../apps/desktop/scripts/check-mac-signature.sh", import.meta.url),
      "utf8",
    );
    for (const piece of [
      'require_id="$' + '{REQUIRE_DEVELOPER_ID:-}"',
      "xcrun stapler validate",
      "the app is not signed with a Developer ID",
      "Gatekeeper does not accept the downloaded app",
    ]) {
      expect(check).toContain(piece);
    }
  });

  it("starts those apps isolated, with the Fake provider, and requires them to answer", () => {
    for (const script of ["check-linux-launch.sh", "check-windows-launch.ps1"]) {
      const text = readFileSync(
        new URL(`../../apps/desktop/scripts/${script}`, import.meta.url),
        "utf8",
      );
      for (const piece of [
        "--fake",
        "--hidden",
        "--home",
        "CODEDEN_UPDATE_CHECK",
        "CODEDEN_GITHUB_SYNC",
        "CODEDEN_BUILTIN_PROVIDERS",
        "/api/health",
        "/api/settings",
        "runner.json",
        "install-token",
        "::error::",
      ]) {
        expect(text, `${script}: ${piece}`).toContain(piece);
      }
    }
  });

  it("is a protected path of the sync workflow, with what it runs", () => {
    const paths = /^ {2}PROTECTED_PATHS: (.+)$/m
      .exec(workflowFile("upstream-sync-merge.yml"))?.[1]
      .split(" ");
    expect(paths).toEqual(
      expect.arrayContaining([
        "scripts/harden/",
        `.github/workflows/${NAME}`,
        "apps/desktop/scripts/",
        "apps/desktop/electron-builder.config.mjs",
        "apps/desktop/build/entitlements.mac.plist",
      ]),
    );
  });
});
