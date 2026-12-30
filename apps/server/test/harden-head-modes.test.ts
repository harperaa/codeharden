import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { diffKeyAt } from "../src/services/factory/github-port-prs";
import type { GithubService } from "../src/services/github/github-service";

/** File modes in a pull request's fingerprint (docs/harden/UPSTREAM-DEVIATIONS.md, row 46). */

type Tree = { truncated: boolean; tree: { path: string; mode: string }[] };
const ADDED = { filename: "a", status: "added", patch: "@@ -0,0 +1 @@\n+b.txt", sha: "s1" };
const treeOf = (mode: string, path = "a"): Tree => ({ truncated: false, tree: [{ path, mode }] });

/** GitHub with one comparison and one answer for the head's tree; null: it can't be read. */
function github(files: object[], tree: Tree | null) {
  const reads: object[] = [];
  const answer = { tree };
  const rest = {
    repos: { compareCommitsWithBasehead: async () => ({ data: { files } }) },
    git: {
      getTree: async (req: object) => {
        reads.push(req);
        if (!answer.tree) throw new Error("unavailable");
        return { data: answer.tree };
      },
    },
  };
  const service = {
    githubRepo: () => ({ owner: "ada", repo: "app", defaultBranch: "main" }),
    client: { run: (fn: (o: unknown) => unknown) => fn({ rest }) },
  } as unknown as GithubService;
  const cache = new Map<string, string | null>();
  const key = () => diffKeyAt(service, "p", "main", "head", cache);
  return { key, reads, answer };
}

describe("the fingerprint of a pull request on GitHub", () => {
  it("is the one without modes for ordinary files, from one read of the head's tree", async () => {
    const { key, reads } = github([ADDED], treeOf("100644"));
    // Written out, so keys kept from before still match.
    const text = '["a",null,"added","@@\\n+b.txt"]\n';
    const expected = createHash("sha256").update(text).digest("hex").slice(0, 24);
    expect([await key(), await key()]).toEqual([expected, expected]);
    expect(reads).toEqual([{ owner: "ada", repo: "app", tree_sha: "head", recursive: "1" }]);
  });

  it("tells an ordinary file, an executable one, a link and a submodule apart", async () => {
    const modes = ["100644", "100755", "120000", "160000"];
    for (const file of [ADDED, { ...ADDED, patch: undefined }]) {
      const keys = await Promise.all(modes.map((m) => github([file], treeOf(m)).key()));
      expect(keys).not.toContain(null);
      expect(new Set(keys).size).toBe(modes.length);
    }
  });

  it("needs no mode for a removed file", async () => {
    const removed = { ...ADDED, status: "removed" };
    expect(await github([removed], treeOf("100644", "other")).key()).not.toBeNull();
  });

  it("is unknown when the tree is cut short or lacks a changed file", async () => {
    const cut = github([ADDED], { ...treeOf("100644"), truncated: true });
    expect([await cut.key(), await cut.key(), cut.reads.length]).toEqual([null, null, 1]);
    expect(await github([ADDED], treeOf("100644", "other")).key()).toBeNull();
  });

  it("is unknown while the tree can't be read, and asked for again", async () => {
    const down = github([ADDED], null);
    expect(await down.key()).toBeNull();
    down.answer.tree = treeOf("100644");
    expect(await down.key()).not.toBeNull();
  });
});
