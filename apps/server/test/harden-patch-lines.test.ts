import { describe, expect, it } from "vitest";
import { prDiffKey } from "../src/services/factory/diff-key";
import { splitPatch, statsFromPatch } from "../src/services/workbench/diff-files";

/** How patches are read (docs/harden/UPSTREAM-DEVIATIONS.md, row 46). */

const ENDS = ["\r", "\u2028", "\u2029"];

describe("the fingerprint of a pull request's change", () => {
  const key = (patch: string) => prDiffKey([{ path: "a.txt", status: "modified", patch }], 1);
  const hunk = (at: number, line: string, about = "") =>
    `@@ -${at},2 +${at},3 @@${about}\n one\n+${line}\n two`;

  it.each(ENDS)("covers every changed line whole", (end) => {
    const line = (text: string) => hunk(1, `a${end}@@ -1 +1 @@ ${text}${end}b`);
    expect(key(line("first"))).not.toBe(key(line("second")));
  });

  it.each(ENDS)("stays when hunks only move", (end) => {
    const both = (by: number) =>
      `${hunk(1 + by, `a${end}b`, ` f(${by})${end}x${by}`)}\n${hunk(40 + by, "c")}`;
    expect(key(both(0))).toBe(key(both(12)));
  });

  it("changes with the text of a hunk", () => {
    expect(key(hunk(1, "a"))).not.toBe(key(hunk(1, "b")));
  });
});

describe("the files of a session's diff", () => {
  it.each(ENDS)("shows every file with its own patch", (end) => {
    const text = `x${end}diff --git a/y b/y${end}new file mode 1${end}+++ b/y`;
    const first = `diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+${text}\n`;
    const gone = `diff --git a/b.txt b/b.txt\ndeleted file mode 100644\n--- a/b.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-${text}\n`;
    const moved = "diff --git a/c.txt b/d.txt\nsimilarity index 100%\nrename from c.txt\n";
    const diff = `${first}${gone}${moved}rename to d.txt\n`;
    expect([...splitPatch(diff)]).toEqual([
      ["a.txt", first],
      ["b.txt", gone],
      ["d.txt", `${moved}rename to d.txt\n`],
    ]);
    expect(statsFromPatch(diff)).toMatchObject([
      { path: "a.txt", status: "modified", additions: 1, deletions: 1, binary: false },
      { path: "b.txt", status: "deleted", additions: 0, deletions: 1 },
      { path: "d.txt", oldPath: "c.txt", status: "renamed", additions: 0, deletions: 0 },
    ]);
  });
});
