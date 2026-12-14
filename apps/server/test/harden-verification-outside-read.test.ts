import type { Octokit } from "@octokit/rest";
import { describe, expect, it } from "vitest";
import {
  codeScanningAbsent,
  MAX_THREAD_PAGES,
  readOutside,
} from "../src/harden/verification/outside-read";

/**
 * Verification phase 2b, reading outside review tools from GitHub
 * (`docs/codeharden-verification-design.md` §3.3, "Findings"): every page of review threads, and
 * "no alerts" only when the repository really has no code scanning.
 */

const REPO = { owner: "acme", repo: "p1" };

const thread = (n: number) => ({
  isResolved: n % 2 === 0,
  comments: {
    nodes: [
      {
        author: { login: "review-bot" },
        path: "src/a.ts",
        line: n,
        startLine: null,
        commit: { oid: "a".repeat(40) },
        url: `https://github.com/acme/p1/pull/7#discussion_r${n}`,
        body: `finding ${n}`,
      },
    ],
  },
});

const page = (nodes: ReturnType<typeof thread>[], next: string | null) => ({
  repository: {
    pullRequest: {
      reviewThreads: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes },
    },
  },
});

/** A scripted Octokit: GraphQL answers by cursor, the alerts call answers or throws. */
function github(o: {
  pages: (after: string | null) => unknown;
  alerts?: () => Promise<unknown[]>;
}) {
  const cursors: Array<string | null> = [];
  const octokit = {
    graphql: async (_q: string, vars: { after: string | null }) => {
      cursors.push(vars.after);
      return o.pages(vars.after);
    },
    paginate: async () => (o.alerts ? o.alerts() : []),
    rest: { codeScanning: { listAlertsForRepo: {} } },
  } as unknown as Octokit;
  const run = <T>(fn: (k: Octokit) => Promise<T>) => fn(octokit);
  return { run, cursors };
}

const refused = (status: number, message: string) =>
  Object.assign(new Error(message), { status, response: { data: { message } } });

describe("reading review threads", () => {
  it("follows pageInfo to the last page", async () => {
    const g = github({
      pages: (after) =>
        after === null ? page([thread(1), thread(2)], "c1") : page([thread(3)], null),
    });
    const read = await readOutside(g.run, REPO, 7);
    expect(g.cursors).toEqual([null, "c1"]);
    expect(read.comments.map((c) => c.line)).toEqual([1, 2, 3]);
    expect(read.comments.map((c) => c.resolved)).toEqual([false, true, false]);
  });

  it("fails visibly instead of reading part of a pull request with too many threads", async () => {
    const g = github({ pages: (after) => page([thread(1)], `${after ?? ""}x`) });
    const read = await readOutside(g.run, REPO, 7);
    expect(read.comments).toEqual([]);
    expect(read.unread).toEqual([
      { source: "review_threads", error: expect.stringMatching(/review threads/) },
    ]);
    expect(g.cursors).toHaveLength(MAX_THREAD_PAGES);
  });
});

describe("reading code scanning alerts", () => {
  it("reads no alerts only when the repository has no code scanning", async () => {
    expect(codeScanningAbsent(refused(404, "no analysis found"))).toBe(true);
    expect(
      codeScanningAbsent(refused(403, "Code scanning is not enabled for this repository")),
    ).toBe(true);
    expect(
      codeScanningAbsent(
        refused(403, "Advanced Security must be enabled for this repository to use code scanning."),
      ),
    ).toBe(true);
    expect(codeScanningAbsent(refused(403, "Resource not accessible by integration"))).toBe(false);
    expect(codeScanningAbsent(refused(500, "Server Error"))).toBe(false);
    const absent = github({
      pages: () => page([], null),
      alerts: () =>
        Promise.reject(refused(403, "Code scanning is not enabled for this repository")),
    });
    expect((await readOutside(absent.run, REPO, 7)).alerts).toEqual([]);
  });

  it("names any other 403 as unread, so a refused read is never taken for no alerts", async () => {
    const g = github({
      pages: () => page([], null),
      alerts: () => Promise.reject(refused(403, "Resource not accessible by integration")),
    });
    const read = await readOutside(g.run, REPO, 7);
    expect(read.alerts).toEqual([]);
    expect(read.unread).toEqual([
      { source: "code_scanning", error: expect.stringMatching(/not accessible/) },
    ]);
  });
});
