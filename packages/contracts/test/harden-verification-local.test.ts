import { describe, expect, it } from "vitest";
import {
  RunnerCommand,
  RunnerCommandResults,
  VERIFICATION_LOCAL_FILES_MAX,
  VERIFICATION_LOCAL_VITEST_SUGGESTION,
  VerificationLocalTestsInput,
  VerificationModeView,
  VerificationSettingsPatch,
} from "../src";

/** Verification's local test jobs (phase 4b): the settings and `harden.verify.*`. */

const JOB = "a1b2c3d4e5f6a7b8c9d0e1f2";

describe("the local test commands a person confirms", () => {
  it("takes the Vitest suggestion, and both null to switch them off", () => {
    expect(VerificationLocalTestsInput.parse(VERIFICATION_LOCAL_VITEST_SUGGESTION)).toEqual(
      VERIFICATION_LOCAL_VITEST_SUGGESTION,
    );
    expect(VerificationLocalTestsInput.parse({ test: "make test", testRelated: null })).toEqual({
      test: "make test",
      testRelated: null,
    });
    expect(VerificationLocalTestsInput.parse({ test: null, testRelated: null })).toEqual({
      test: null,
      testRelated: null,
    });
  });

  it("refuses shell syntax, a related command without a {files} word, and one without test", () => {
    for (const test of ["pnpm test && rm x", "a; b", "a | b", "a > out", "$(x)", "`x`", "a\\b"]) {
      expect(VerificationLocalTestsInput.safeParse({ test, testRelated: null }).success).toBe(
        false,
      );
    }
    expect(
      VerificationLocalTestsInput.safeParse({ test: "t", testRelated: "vitest related" }).success,
    ).toBe(false);
    expect(
      VerificationLocalTestsInput.safeParse({ test: "t", testRelated: "vitest --{files}" }).success,
    ).toBe(false);
    expect(
      VerificationLocalTestsInput.safeParse({ test: null, testRelated: "v {files}" }).success,
    ).toBe(false);
    expect(
      VerificationLocalTestsInput.safeParse({ test: "t", testRelated: null, extra: 1 }).success,
    ).toBe(false);
  });

  it("is taken in a settings patch only with confirm: true", () => {
    const localTests = VERIFICATION_LOCAL_VITEST_SUGGESTION;
    expect(VerificationSettingsPatch.safeParse({ localTests }).success).toBe(false);
    expect(VerificationSettingsPatch.parse({ localTests, confirm: true })).toEqual({
      localTests,
      confirm: true,
    });
  });

  it("shows on the mode view, off by default", () => {
    const view = VerificationModeView.parse({
      projectId: "p1",
      mode: false,
      active: false,
      blocked: null,
      record: null,
    });
    expect(view.localTests).toEqual({ test: null, testRelated: null, confirmedAt: null });
  });
});

describe("harden.verify.*", () => {
  const start = {
    name: "harden.verify.start" as const,
    sessionId: "s1",
    jobId: JOB,
    cwd: "/ws/r1",
    kind: "testRelated" as const,
    command: "pnpm exec vitest related --run {files}",
    files: ["src/a.ts", "src/a.test.ts"],
    headSha: "a".repeat(40),
    timeoutMs: 60_000,
  };

  it("round-trips the commands and their results", () => {
    expect(RunnerCommand.parse(start)).toEqual(start);
    const status = { name: "harden.verify.status" as const, sessionId: "s1", jobId: JOB };
    expect(RunnerCommand.parse(status)).toEqual(status);
    const stop = { name: "harden.verify.stop" as const, sessionId: "s1", jobId: JOB };
    expect(RunnerCommand.parse(stop)).toEqual(stop);
    expect(RunnerCommandResults["harden.verify.start"].parse({ jobId: JOB })).toEqual({
      jobId: JOB,
    });
    const state = {
      jobId: JOB,
      known: true,
      result: { state: "failed", failedFiles: ["src/a.test.ts"], detail: "exited 1" },
    };
    expect(RunnerCommandResults["harden.verify.status"].parse(state)).toEqual(state);
    expect(RunnerCommandResults["harden.verify.stop"].parse({ stopped: true })).toEqual({
      stopped: true,
    });
  });

  it("takes only a full commit id, a job id, plain relative paths and a bounded list", () => {
    expect(() => RunnerCommand.parse({ ...start, headSha: "main" })).toThrow();
    expect(() => RunnerCommand.parse({ ...start, jobId: "JOB" })).toThrow();
    for (const bad of ["/etc/passwd", "../x.ts", "a/../../x", "--reporter=x", "-x"]) {
      expect(() => RunnerCommand.parse({ ...start, files: [bad] })).toThrow();
    }
    const many = Array.from({ length: VERIFICATION_LOCAL_FILES_MAX + 1 }, (_, i) => `f${i}.ts`);
    expect(() => RunnerCommand.parse({ ...start, files: many })).toThrow();
    expect(() => RunnerCommand.parse({ ...start, command: "pnpm test; rm -r x" })).toThrow();
    // A running job reads as no result, never as a result of `running`.
    expect(
      RunnerCommandResults["harden.verify.status"].safeParse({
        jobId: JOB,
        known: true,
        result: { state: "running", failedFiles: null, detail: "" },
      }).success,
    ).toBe(false);
  });
});
