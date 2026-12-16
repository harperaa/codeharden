import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Call site 7 (`docs/codeharden-verification-design.md` §5): `create_pull_request` asks preflight
 * first. Its answer is returned with nothing committed, pushed or opened; otherwise the pull
 * request opens as usual with preflight's line added.
 */

const preflight = vi.hoisted(() => ({ result: { line: null } as object }));
vi.mock("../src/harden/verification/preflight-hook", () => ({
  hardenPreflight: async () => preflight.result,
}));

const { createPullRequestTool } = await import("../src/mcp/tools/github/create-pull-request");

const created = {
  number: 9,
  url: "https://github.com/acme/p1/pull/9",
  state: "open",
  created: true,
  branch: "codeden/feature",
  base: "main",
  commit: null,
};

function call() {
  const createPullRequest = vi.fn(async () => created);
  const services = {
    factory: { assertMayOpenPr: () => undefined },
    github: { createPullRequest },
  };
  const text = createPullRequestTool.handler(
    { title: "Add it" } as never,
    {
      services,
      sessionId: "s1",
    } as never,
  );
  return { text, createPullRequest };
}

afterEach(() => {
  preflight.result = { line: null };
});

describe("create_pull_request with preflight", () => {
  it("returns preflight's answer and opens nothing", async () => {
    preflight.result = { answer: "Preflight found problems" };
    const { text, createPullRequest } = call();
    expect(await text).toBe("Preflight found problems");
    expect(createPullRequest).not.toHaveBeenCalled();
  });

  it("opens as usual and adds preflight's line", async () => {
    preflight.result = { line: "preflight: stage 0 passed" };
    const { text, createPullRequest } = call();
    expect(await text).toMatch(/^Opened pull request #9 .*\npreflight: stage 0 passed$/s);
    expect(createPullRequest).toHaveBeenCalledOnce();
  });

  it("opens as usual without a line when there was no preflight", async () => {
    const { text } = call();
    expect(await text).toMatch(/Attach evidence with attach_evidence\.$/);
  });
});
