import { FactoryTuning, type VerificationAudit } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dependencyBlobs, isAuditInput } from "../src/harden/verification/audit-head";
import {
  auditInputKey,
  judgedDependencies,
  reusableAudit,
} from "../src/harden/verification/audit-reuse";
import type { Exec } from "../src/services/exec";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Audit reuse (phase 4b, `docs/codeharden-verification-mode.md`, "Reruns"): a stored failure is
 * reused only for the same dependency files and command, under 24 hours old; it can turn a run
 * red sooner, never green, because the audit always runs on the run's own head.
 */

const AUDIT = "pnpm audit --audit-level high";
const BLOBS = [
  { path: "package.json", blob: "1".repeat(40) },
  { path: "pnpm-lock.yaml", blob: "2".repeat(40) },
];
const KEY = auditInputKey(AUDIT, BLOBS);
const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const HOUR = 3_600_000;

const stored = (over: Partial<VerificationAudit> = {}): VerificationAudit => ({
  id: "au-1",
  projectId: "p1",
  runId: "run-1",
  prNumber: 7,
  headSha: SHA_A,
  inputKey: KEY,
  ok: false,
  detail: "1 high severity vulnerability",
  at: new Date(NOW - HOUR).toISOString(),
  ...over,
});

describe("the audit's input key", () => {
  it("is the dependency files' blobs and the command, whatever their order", () => {
    expect(auditInputKey(AUDIT, [...BLOBS].reverse())).toBe(KEY);
    expect(auditInputKey(`  ${AUDIT} `, BLOBS)).toBe(KEY);
  });

  it("changes when a dependency file's blob, its set of files or the command changes", () => {
    const changedBlob = [BLOBS[0], { path: "pnpm-lock.yaml", blob: "3".repeat(40) }];
    expect(auditInputKey(AUDIT, changedBlob as typeof BLOBS)).not.toBe(KEY);
    expect(
      auditInputKey(AUDIT, [...BLOBS, { path: "a/package.json", blob: "4".repeat(40) }]),
    ).not.toBe(KEY);
    expect(auditInputKey("npm audit", BLOBS)).not.toBe(KEY);
  });
});

describe("which stored audit a run may start from", () => {
  it("reuses the newest failure with the same key under 24 hours old", () => {
    expect(reusableAudit([stored()], KEY, NOW)?.id).toBe("au-1");
  });

  it("never reuses a pass, nor an older failure behind a newer pass", () => {
    expect(reusableAudit([stored({ ok: true })], KEY, NOW)).toBeNull();
    const newerPass = stored({ id: "au-2", ok: true, at: new Date(NOW - 60_000).toISOString() });
    expect(reusableAudit([stored(), newerPass], KEY, NOW)).toBeNull();
  });

  it("reuses nothing for another key", () => {
    expect(reusableAudit([stored({ inputKey: "other" })], KEY, NOW)).toBeNull();
  });

  it("reuses nothing 24 hours or more old, or stored in the future", () => {
    expect(
      reusableAudit([stored({ at: new Date(NOW - 24 * HOUR).toISOString() })], KEY, NOW),
    ).toBeNull();
    expect(
      reusableAudit([stored({ at: new Date(NOW + HOUR).toISOString() })], KEY, NOW),
    ).toBeNull();
    expect(
      reusableAudit([stored({ at: new Date(NOW - 23 * HOUR).toISOString() })], KEY, NOW),
    ).not.toBeNull();
  });

  it("stores only results that judged the dependency files", () => {
    expect(judgedDependencies("1 high severity vulnerability")).toBe(true);
    expect(judgedDependencies("the audit timed out")).toBe(false);
    expect(judgedDependencies("pnpm is not installed")).toBe(false);
    expect(judgedDependencies("no audit command")).toBe(false);
  });
});

describe("the head's dependency files", () => {
  const listing = [
    `100644 blob ${"1".repeat(40)}\tpackage.json`,
    `100644 blob ${"2".repeat(40)}\tpnpm-lock.yaml`,
    `100644 blob ${"5".repeat(40)}\tsrc/a.ts`,
    `160000 commit ${"6".repeat(40)}\tvendor/package.json`,
    `100644 blob ${"7".repeat(40)}\tapps/web/package.json`,
  ].join("\0");
  const exec = (code: number, stdout: string): Exec =>
    (async () => ({
      code,
      stdout,
      stderr: "",
      notFound: false,
      timedOut: false,
      path: "git",
    })) as Exec;

  it("lists the dependency group's blobs at the head, submodules left out", async () => {
    expect(await dependencyBlobs(exec(0, `${listing}\0`), "/repo", SHA_A)).toEqual([
      { path: "apps/web/package.json", blob: "7".repeat(40) },
      { path: "package.json", blob: "1".repeat(40) },
      { path: "pnpm-lock.yaml", blob: "2".repeat(40) },
    ]);
  });

  it("keys every install input: nested settings, other managers' files, patches", async () => {
    const paths = [
      ".npmrc",
      "apps/web/.npmrc",
      ".yarnrc.yml",
      ".pnpmfile.cjs",
      "bunfig.toml",
      "tools/pnpm-workspace.yaml",
      "go.sum",
      "patches/left-pad@1.3.0.patch",
      ".yarn/patches/lodash.patch",
    ];
    const all = paths.map((p, i) => `100644 blob ${String(i).repeat(40)}\t${p}`).join("\0");
    const listed = await dependencyBlobs(exec(0, `${all}\0`), "/repo", SHA_A);
    expect(listed?.map((b) => b.path).sort()).toEqual([...paths].sort());
    expect(isAuditInput("src/a.ts")).toBe(false);
  });

  it("is unknown when a dependency file is a link", async () => {
    const link = (path: string) =>
      [listing, `120000 blob ${"8".repeat(40)}\t${path}`, ""].join("\0");
    expect(await dependencyBlobs(exec(0, link(".npmrc")), "/repo", SHA_A)).toBeNull();
    // A link that isn't a dependency file changes nothing.
    const other = link("docs/link.md");
    expect(await dependencyBlobs(exec(0, other), "/repo", SHA_A)).toHaveLength(3);
  });

  it("is unknown when git can't list the head, or for anything but a full commit id", async () => {
    expect(await dependencyBlobs(exec(128, ""), "/repo", SHA_A)).toBeNull();
    expect(await dependencyBlobs(exec(0, listing), "/repo", "HEAD")).toBeNull();
  });
});

describe("a run's audit with reuse", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
    env.service.setMode("p1", true);
    env.state.tuning = FactoryTuning.parse({ auditCommand: AUDIT });
    env.state.dependencyBlobs.set(SHA_A, BLOBS);
    env.state.dependencyBlobs.set(SHA_B, BLOBS);
  });
  afterEach(() => env.close());

  const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
  const security = (runId: string) =>
    env.service.db.checks({ runId }).filter((c) => c.check === "security");
  const audits = () =>
    env.service.db
      .records({ kinds: ["audit.recorded"] })
      .flatMap((r) => (r.kind === "audit.recorded" ? [r.payload] : []));

  /** A failed audit on SHA_A, stored; then SHA_B is pushed and its own audit held. */
  async function failOnAThenPushB() {
    env.state.auditResult = { ok: false, detail: "1 high severity vulnerability" };
    env.state.pr = { ...env.state.pr, headSha: SHA_A };
    await env.service.consider("p1", 7);
    await env.settle(2);
    expect(audits()).toEqual([
      expect.objectContaining({ headSha: SHA_A, inputKey: KEY, ok: false }),
    ]);
    let release: () => void = () => undefined;
    env.state.auditHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.service.consider("p1", 7);
    await env.settle(2);
    const run = runs().find((r) => r.headSha === SHA_B);
    if (!run) throw new Error("no run on the new head");
    return { run, release };
  }

  it("fails security sooner on a stored failure with the same dependency files", async () => {
    const { run, release } = await failOnAThenPushB();
    const first = runs().find((r) => r.headSha === SHA_A);
    // The new head's own audit started, and is still running.
    expect(env.state.audits).toEqual([SHA_A, SHA_B]);
    expect(security(run.id).at(-1)).toMatchObject({
      state: "fail",
      cause: "vulnerable_dependency",
      inputKey: KEY,
      reused: { fromRunId: first?.id, inputKey: KEY },
    });
    expect(security(run.id).at(-1)?.detail).toContain("reused from the audit of");
    release();
  });

  it("never turns green on reuse: only the head's own audit passes security", async () => {
    const { run, release } = await failOnAThenPushB();
    env.state.auditResult = { ok: true, detail: "`pnpm audit` passed" };
    release();
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(3);
    const rows = security(run.id);
    expect(rows.map((c) => [c.state, c.reused !== null])).toEqual([
      ["fail", true],
      ["pass", false],
    ]);
    expect(runs().find((r) => r.id === run.id)?.state).toBe("passed");
    // The fresh pass is stored too, newer than the failure: nothing is reused from now on.
    expect(audits().map((a) => a.ok)).toEqual([false, true]);
  });

  it("records the head's own failure again after a reused one", async () => {
    const { run, release } = await failOnAThenPushB();
    release();
    await env.settle(2);
    expect(security(run.id).map((c) => [c.state, c.reused !== null])).toEqual([
      ["fail", true],
      ["fail", false],
    ]);
  });

  it("reuses nothing when the new head changed a dependency file", async () => {
    env.state.dependencyBlobs.set(SHA_B, [
      BLOBS[0],
      { path: "pnpm-lock.yaml", blob: "9".repeat(40) },
    ] as typeof BLOBS);
    const { run, release } = await failOnAThenPushB();
    expect(security(run.id)).toEqual([]);
    release();
  });

  it("reuses nothing 24 hours after the stored failure", async () => {
    env.state.auditResult = { ok: false, detail: "1 high severity vulnerability" };
    await env.service.consider("p1", 7);
    await env.settle(2);
    env.minutes(24 * 60);
    env.state.auditHold = new Promise<void>(() => undefined);
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.service.consider("p1", 7);
    await env.settle(2);
    const run = runs().find((r) => r.headSha === SHA_B);
    expect(security(run?.id as string)).toEqual([]);
  });

  it("still audits the head when its dependency files can't be read, and stores nothing", async () => {
    env.ports.dependencyBlobs = () => {
      throw new Error("no such project");
    };
    env.state.auditResult = { ok: false, detail: "1 high severity vulnerability" };
    await env.service.consider("p1", 7);
    await env.settle(2);
    const run = runs().at(-1);
    expect(env.state.audits).toEqual([SHA_A]);
    expect(security(run?.id as string).at(-1)).toMatchObject({
      state: "fail",
      inputKey: "",
      reused: null,
    });
    expect(security(run?.id as string).at(-1)?.detail).toContain("1 high severity vulnerability");
    expect(audits()).toEqual([]);
  });

  it("reuses nothing when the audit command changed", async () => {
    env.state.auditResult = { ok: false, detail: "1 high severity vulnerability" };
    await env.service.consider("p1", 7);
    await env.settle(2);
    env.state.tuning = FactoryTuning.parse({ auditCommand: "npm audit" });
    env.state.auditHold = new Promise<void>(() => undefined);
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.service.consider("p1", 7);
    await env.settle(2);
    const run = runs().find((r) => r.headSha === SHA_B);
    expect(security(run?.id as string)).toEqual([]);
  });
});
