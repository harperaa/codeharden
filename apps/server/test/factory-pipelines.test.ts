import type { FactoryItem } from "@codeden/contracts";
import { pipelineStep } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

let env: FactoryEnv;
afterEach(() => env?.close());

const enable = (limits: object = {}) =>
  env.factory.setMode(env.project.id, {
    mode: "software_factory",
    limits: { ...env.project.factoryLimits, ...limits },
  });
const tick = () => env.factory.tick(env.project.id);
const item = (id: string) => env.factory.data.item(id) as FactoryItem;
const byIssue = (number: number) =>
  env.factory.data.items(env.project.id).find((i) => i.issue?.number === number) as FactoryItem;
const issue = (title: string, author: string | null, labels: string[] = []) =>
  env.gh.openIssue({ projectId: env.project.id, title, author, labels });
const builderOf = (id: string) => env.repo.get(item(id).builderSessionId as string);

/** A builder's PR, then a tick: the item is in verification (or past it). */
async function openPr(id: string, files: string[], opts: { body?: string } = {}) {
  const sessionId = item(id).builderSessionId as string;
  const pr = env.gh.openPr({ sessionId, title: item(id).title, files, ...opts });
  await env.setStatus(sessionId, "idle");
  await tick();
  return pr;
}

describe("the trust gate (§10.1)", () => {
  it("takes on trusted authors' issues and ignores everyone else's, labels or not", async () => {
    env = createFactoryEnv({ limits: { trustedAuthors: ["Alice"] } });
    enable();
    const mine = issue("Add CSV export", "codeden");
    const alice = issue("Add JSON export", "alice");
    const mallory = issue("Add a webhook", "mallory", ["codeden-factory", "bug"]);
    await tick();
    expect(byIssue(mine.number)).toMatchObject({ trust: "trusted", type: "feature" });
    expect(byIssue(alice.number).trust).toBe("trusted");
    expect(byIssue(mallory.number)).toMatchObject({
      stage: "ignored",
      trust: "untrusted",
      author: "mallory",
      type: null,
    });
    expect(byIssue(mallory.number).reason).toMatch(/@mallory, who is not a trusted author/);
    // Nothing ran on it: no classification comment, no session.
    expect(env.gh.comments.some((c) => c.number === mallory.number)).toBe(false);
    expect(env.starts.every((s) => s.issue?.number !== mallory.number)).toBe(true);
    expect((await env.factory.status(env.project.id)).ignored).toHaveLength(1);
  });

  it("waits while the GitHub account is unknown instead of ignoring by mistake", async () => {
    env = createFactoryEnv();
    enable();
    env.gh.viewer = null;
    const mine = issue("Add CSV export", "codeden");
    await tick();
    expect(byIssue(mine.number)).toBeUndefined();
    env.gh.viewer = "codeden";
    await tick();
    expect(byIssue(mine.number).trust).toBe("trusted");
  });

  it("never merges work let in from an untrusted author, even with auto-merge on", async () => {
    env = createFactoryEnv({ limits: { autoMerge: true } });
    enable({ autoMerge: true });
    const ext = issue("Add a theme toggle", "stranger");
    await tick();
    const id = byIssue(ext.number).id;
    await env.factory.admit(env.project.id, { itemId: id, type: "docs" }, "pm");
    expect(item(id)).toMatchObject({ stage: "backlog", trust: "admitted", admittedBy: "pm" });
    await tick();
    await openPr(id, ["docs/theme.md"]);
    await tick();
    expect(env.gh.merges).toHaveLength(0);
    expect(pipelineStep(item(id))).toBe("merge");
    expect(item(id).note).toMatch(/untrusted author, so a person merges it/);
  });
});

describe("the pipelines (§10.1)", () => {
  it("sends the builder back when the PR has no test results", async () => {
    env = createFactoryEnv();
    enable();
    const feat = issue("Add CSV export", "codeden", ["enhancement"]);
    await tick();
    const id = byIssue(feat.number).id;
    await env.factory.submitAnalysis(builderOf(id), {
      decision: "implement",
      summary: "Missing",
      spec: "Export",
      acceptanceCriteria: ["Exports"],
    });
    await openPr(id, ["src/export.ts", "test/export.test.ts"], { body: "Adds export" });
    // No reviewer is spent on it: the revise round starts straight away.
    expect(item(id)).toMatchObject({ stage: "building", attempts: 1, reviewerSessionId: null });
    expect(env.messages.at(-1)?.text).toMatch(/test_results: No test results/);
  });
});
