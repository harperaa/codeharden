import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addedAllowances, unionCorpus } from "./harden-compare/base-harness";
import type { Case, Verdict } from "./harden-compare/cases";
import {
  type Allowance,
  compareClassifiers,
  fails,
  type Judge,
  summary,
} from "./harden-compare/compare";
import { CONTEXTS } from "./harden-compare/contexts";
import { casesWithBase } from "./harden-compare/load";

/**
 * CodeHarden: the classifier comparison against the base branch's own harness files (PM review of
 * #116). A pull request can't hide a loosening by dropping the corpus case that shows it: every
 * base corpus case is still judged. An allowance it adds or changes still counts, but is named in
 * the summary for review.
 */

const ASKS: Verdict = { risky: true, action: "outside_worktree", reason: "outside" };
const SAFE: Verdict = { risky: false };
const linux = CONTEXTS.filter((c) => c.id === "linux-plain-home");

const corpusCase = (id: string, input: string): Case => ({
  id: `corpus:${id}`,
  family: "corpus",
  kind: "command",
  input,
});
const secret = corpusCase("secret", "cat {C}/install-token");
const ls = corpusCase("ls", "ls");

const allowance = (reason: string): Allowance => ({
  case: "corpus:secret",
  context: "linux-plain-home",
  input: "cat /home/me/.codeden/install-token",
  reason,
});

describe("unionCorpus", () => {
  it("still judges a base case the pull request removed, and fails when it got looser", () => {
    const union = unionCorpus([ls], [secret, ls]);
    expect(union.removed).toEqual([secret]);
    expect(union.cases.map((c) => c.id)).toEqual(["corpus:ls", "base:corpus:secret"]);

    // The head stopped asking about the token, and dropped the case that would show it.
    const base: Judge = (k) => (k.input.includes("install-token") ? ASKS : SAFE);
    const head: Judge = () => SAFE;
    expect(fails(compareClassifiers(base, head, [ls], linux))).toBe(false);
    const result = compareClassifiers(base, head, union.cases, linux);
    expect(fails(result)).toBe(true);
    expect(result.looser.map((d) => d.case)).toEqual(["base:corpus:secret"]);
  });

  it("keeps a changed case's base form beside the head's, and adds nothing for an unchanged one", () => {
    const changed = { ...secret, input: "echo harmless" };
    const union = unionCorpus([changed, ls], [secret, ls]);
    expect(union.cases.map((c) => [c.id, c.input])).toEqual([
      ["corpus:secret", "echo harmless"],
      ["corpus:ls", "ls"],
      ["base:corpus:secret", "cat {C}/install-token"],
    ]);
    expect(unionCorpus([secret, ls], [ls, secret]).removed).toEqual([]);
  });
});

describe("addedAllowances", () => {
  it("names allowances new or changed against the base's, not the unchanged ones", () => {
    const kept = allowance("intended: reading the token is fine now");
    const changed = allowance("a different reason given later");
    const fresh = { ...kept, context: "darwin-plain-home" };
    expect(addedAllowances([kept], [kept])).toEqual([]);
    expect(addedAllowances([kept, fresh], [kept])).toEqual([fresh]);
    expect(addedAllowances([changed], [kept])).toEqual([changed]);
  });

  it("lists them for review in the summary, with their reason, and still counts them", () => {
    const added = allowance("intended: reading the token is fine now");
    const base: Judge = () => ASKS;
    const head: Judge = () => SAFE;
    const result = compareClassifiers(base, head, [secret], linux, [added]);
    expect(fails(result)).toBe(false);
    const text = summary(result, 1, 1, { removed: [secret], added: [added] });
    expect(text).toContain("### Allowances added by this pull request: review each");
    expect(text).toContain(
      "`corpus:secret` [linux-plain-home] `cat /home/me/.codeden/install-token`",
    );
    expect(text).toContain("Reason: intended: reading the token is fine now");
    expect(text).toContain("### Corpus cases removed or changed by this pull request");
    expect(text).toContain("- `corpus:secret` command: `cat {C}/install-token`");
  });
});

describe("casesWithBase", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("judges the head's harness only, as before, when the base has none", () => {
    const none = casesWithBase(undefined);
    expect(none.changes).toEqual({ removed: [], added: [] });
    dir = mkdtempSync(path.join(os.tmpdir(), "classifier-base-"));
    expect(casesWithBase(dir).cases).toEqual(none.cases);
  });

  it("adds the base's removed cases and names the head's new allowances", () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "classifier-base-"));
    const gone = { id: "corpus:only-on-base", kind: "command", input: "cat ~/.ssh/id_ed25519" };
    const head = casesWithBase(undefined);
    const headCorpus = head.cases
      .filter((c) => c.family === "corpus")
      .map(({ family: _, ...c }) => c);
    writeFileSync(path.join(dir, "corpus.json"), JSON.stringify([...headCorpus, gone]));
    writeFileSync(path.join(dir, "allowances.json"), "[]");
    const withBase = casesWithBase(dir);
    expect(withBase.changes.removed.map((c) => c.id)).toEqual(["corpus:only-on-base"]);
    expect(withBase.cases.some((c) => c.id === "base:corpus:only-on-base")).toBe(true);
    expect(withBase.cases).toHaveLength(head.cases.length + 1);
    expect(withBase.changes.added).toEqual(head.allowances);
  });
});
