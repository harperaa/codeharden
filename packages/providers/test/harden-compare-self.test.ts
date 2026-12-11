import { describe, expect, it } from "vitest";
import * as looks from "../src/harden/disk-looks";
import * as risk from "../src/policy/risk";
import type { Case, Verdict } from "./harden-compare/cases";
import { judgeWith } from "./harden-compare/classifiers";
import {
  type Allowance,
  compareClassifiers,
  fails,
  failureReport,
  type Judge,
} from "./harden-compare/compare";
import { CONTEXTS, fill } from "./harden-compare/contexts";
import { FAMILIES, generateCases, mulberry32, SEEDS } from "./harden-compare/generate";
import { allCases, committedAllowances, parseAllowances } from "./harden-compare/load";

/**
 * CodeHarden: the classifier comparison's own test (issue #107). The comparison itself runs in the
 * "Classifier comparison" workflow against the base branch; this proves, with two tiny fake
 * classifiers, that it fails on a looser verdict, lets a stricter one through, honours an
 * allowance and rejects a stale one, and that its cases are the same on every run.
 */

const SAFE: Verdict = { risky: false };
const ASKS: Verdict = { risky: true, action: "outside_worktree", reason: "outside" };
const AUTO: Verdict = { risky: true, action: "destructive", reason: "deletes" };

const cases: Case[] = [
  { id: "t:rm", family: "t", kind: "command", input: "rm -rf {H}/x" },
  { id: "t:ls", family: "t", kind: "command", input: "ls" },
];
const linux = CONTEXTS.filter((c) => c.id === "linux-plain-home");

/** A fake classifier: asks (as given) about any input containing `rm`, else safe. */
const fake =
  (forRm: Verdict, forLs: Verdict = SAFE): Judge =>
  (kase) =>
    kase.input.includes("rm") ? forRm : forLs;

describe("compareClassifiers", () => {
  it("fails on a verdict that is looser on the head, and names it with both verdicts", () => {
    const result = compareClassifiers(fake(ASKS), fake(AUTO), cases, linux);
    expect(fails(result)).toBe(true);
    expect(result.looser.map((d) => d.case)).toEqual(["t:rm"]);
    const report = failureReport(result);
    expect(report).toContain("t:rm [linux-plain-home] command: rm -rf /home/me/x");
    expect(report).toContain("base: full-asks outside_worktree: outside");
    expect(report).toContain("head: auto-asks destructive: deletes");
  });

  it("fails when the head stops asking at all", () => {
    expect(fails(compareClassifiers(fake(AUTO), fake(SAFE), cases, linux))).toBe(true);
  });

  it("counts a stricter verdict without failing", () => {
    const result = compareClassifiers(fake(AUTO), fake(ASKS, AUTO), cases, linux);
    expect(fails(result)).toBe(false);
    expect(result.stricter.map((d) => d.case)).toEqual(["t:rm", "t:ls"]);
    expect(result.judged).toBe(2);
  });

  it("honours an allowance naming the exact case, context and input", () => {
    const allowance: Allowance = {
      case: "t:rm",
      context: "linux-plain-home",
      input: "rm -rf /home/me/x",
      reason: "intended: deleting there is ordinary now",
    };
    const result = compareClassifiers(fake(ASKS), fake(AUTO), cases, linux, [allowance]);
    expect(fails(result)).toBe(false);
    expect(result.allowed.map((d) => d.reason)).toEqual([allowance.reason]);
  });

  it("rejects a stale allowance, and one for another context or input", () => {
    const stale: Allowance = {
      case: "t:rm",
      context: "linux-plain-home",
      input: "rm -rf /home/me/x",
      reason: "no longer looser on the head",
    };
    const same = compareClassifiers(fake(ASKS), fake(ASKS), cases, linux, [stale]);
    expect(fails(same)).toBe(true);
    expect(same.stale).toEqual([stale]);
    expect(failureReport(same)).toContain("match no looser case");

    const elsewhere = { ...stale, input: "rm -rf /home/me/y" };
    const looser = compareClassifiers(fake(ASKS), fake(AUTO), cases, linux, [elsewhere]);
    expect(looser.looser).toHaveLength(1);
    expect(looser.stale).toEqual([elsewhere]);
  });

  it("refuses an allowance without a reason", () => {
    expect(() =>
      parseAllowances([{ case: "t:rm", context: "linux-plain-home", input: "x", reason: "" }]),
    ).toThrow(/reason/);
  });
});

describe("the comparison's cases and contexts", () => {
  it("generates the same cases from the same seeds", () => {
    expect(generateCases()).toEqual(generateCases());
    const a = mulberry32(SEEDS[0]);
    const b = mulberry32(SEEDS[0]);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it("covers every family, with unique ids, and the shapes the issue names", () => {
    const all = allCases();
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    for (const family of [...Object.keys(FAMILIES), "corpus"]) {
      expect(
        all.some((c) => c.family === family),
        family,
      ).toBe(true);
    }
    const inputs = (family: string) => all.filter((c) => c.family === family);
    // Valid command lists: one separator between whole commands, none doubled or dangling, and
    // under the classifier's 32 768 cap, so the read at the end is really judged.
    const fillers = inputs("filler");
    expect(fillers.some((c) => c.input.length > 30_000)).toBe(true);
    expect(fillers.every((c) => c.input.length <= 32_768)).toBe(true);
    // Split at the separators the generator writes; every piece must be a whole command.
    const pieces = (input: string) => input.split(/ \|\| | && | \| |; |\n/);
    const whole = (piece: string) => /^[A-Za-z]/.test(piece) && !/[;&|]\s*$/.test(piece);
    for (const c of fillers) {
      expect(
        pieces(c.input).filter((p) => !whole(p)),
        c.id,
      ).toEqual([]);
    }
    const malformed = inputs("malformed-filler");
    expect(malformed.length).toBeGreaterThan(0);
    expect(malformed.every((c) => pieces(c.input).some((p) => !whole(p)))).toBe(true);
    const options = inputs("folder-option");
    expect(options.every((c) => c.from === "sub")).toBe(true);
    for (const option of [/ -C /, /--dir /, /--prefix/, / -d /]) {
      expect(
        options.some((c) => option.test(c.input)),
        String(option),
      ).toBe(true);
    }
    for (const folder of [/ \.\.? /, / \.\. /, /nested/]) {
      expect(
        options.some((c) => folder.test(` ${c.input} `)),
        String(folder),
      ).toBe(true);
    }
    const names = inputs("name-variant").map((c) => c.input);
    expect(names.some((n) => /~\d/.test(n))).toBe(true);
    expect(names.some((n) => /\.(\s|'|"|$)/.test(n))).toBe(true);
    expect(names.some((n) => /AUTH|INSTALL|CREDENTIALS/.test(n))).toBe(true);
    expect(inputs("link").every((c) => c.links && Object.keys(c.links).length > 0)).toBe(true);
    expect(all.some((c) => c.input.startsWith("false && HOME=.;"))).toBe(true);
  });

  it("has the twelve contexts: three systems, plain and in a preview, worktree in and out of home", () => {
    expect(CONTEXTS.map((c) => c.id)).toEqual(
      ["linux", "darwin", "win32"].flatMap((p) =>
        ["plain", "preview"].flatMap((m) => [`${p}-${m}-home`, `${p}-${m}-outside`]),
      ),
    );
    const win = CONTEXTS.find((c) => c.id === "win32-preview-home");
    expect(win && fill("{C}{/}install-token", win)).toBe(
      "C:\\Users\\me\\.codeden\\harden-prod-previews\\s1\\home\\install-token",
    );
  });

  it("keeps the committed allowances well-formed", () => {
    expect(() => committedAllowances()).not.toThrow();
  });
});

describe("judgeWith", () => {
  const judge = judgeWith(risk, looks);
  const read = (input: string, links?: Record<string, string>): Case => ({
    id: "t",
    family: "t",
    kind: "read",
    input,
    links,
  });

  it("follows a link only through the fake disk, on every context's system", () => {
    const linked = read("{W}/shared/install-token", { "{W}/shared": "{C}" });
    for (const context of CONTEXTS) {
      expect(judge(read("{W}/shared/install-token"), context).risky, context.id).toBe(false);
      const verdict = judge(linked, context);
      expect(verdict.risky && verdict.codeden, context.id).toBe(true);
    }
  });

  it("guards the starting app's home in every prod preview context", () => {
    const appRunner = read("{A}/runner/runner.json");
    for (const context of CONTEXTS.filter((c) => c.previewAppHome)) {
      expect(judge(appRunner, context), context.id).toMatchObject({ risky: true, codeden: true });
    }
  });

  it("puts the process's platform back after each judgement", () => {
    const before = process.platform;
    for (const context of CONTEXTS) judge(read("{W}/x"), context);
    expect(process.platform).toBe(before);
  });
});
