import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DashboardRollup } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDashboardEnv,
  type DashboardEnv,
  factoryView,
  inboxItem,
  modelReply,
  pr,
  project,
  questionItem,
  session,
  withFiles,
} from "./support/dashboard-env";

let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const rollup = async () => DashboardRollup.parse(await env.service.rollup());
const itemOf = async (id: string) => (await rollup()).items.find((i) => i.id === id);
/** Let the background work run: a head's files first, then its brief. */
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await env.service.rollup();
    await env.service.assessor.drain();
  }
};

describe("dashboard rollup: sources", () => {
  it("makes one item of a pull request the projection, the inbox and the factory all know", async () => {
    env.prs.set("p1", [pr("p1", 12)]);
    env.inbox.push(
      inboxItem("i-review", {
        kind: "pr_review",
        notify: "needs_you",
        pr: { number: 12, url: "https://github.com/acme/p1/pull/12", state: "open" },
      }),
    );
    env.factory.set(
      "p1",
      factoryView({
        needs: [
          {
            itemId: "f1",
            title: "Factory title",
            need: "merge",
            label: "Review and merge PR #12",
            prNumber: 12,
            issue: { number: 3, url: "https://github.com/acme/p1/issues/3", title: "Bug" },
            sessionId: "s-b",
            createdAt: env.now.toISOString(),
            updatedAt: env.now.toISOString(),
            reason: null,
            specVersion: null,
          },
        ],
      }),
    );
    await withFiles(env, "p1", 12);
    const r = await rollup();
    const prs = r.items.filter((i) => i.pr?.number === 12);
    expect(prs).toHaveLength(1);
    const item = prs[0];
    expect(item?.kind).toBe("pull_request");
    expect(item?.need).toBe("Review and merge PR #12");
    expect(item?.refs).toMatchObject({
      inboxItemId: "i-review",
      factoryItemId: "f1",
      issueNumber: 3,
    });
    expect(item?.actions[0]).toMatchObject({ kind: "merge", primary: true, confirm: true });
    expect(item?.needsYou).toBe(true);
    expect(item?.assessment.confidence?.value).toBeGreaterThan(0);
  });

  it("maps every inbox kind that waits on a person, and leaves notices out", async () => {
    env.inbox.push(
      inboxItem("q", { kind: "question" }),
      inboxItem("a", { kind: "approval" }),
      inboxItem("f", { kind: "run_failed", notify: "failure" }),
      inboxItem("f-factory", { kind: "run_failed", notify: "factory" }),
      inboxItem("inbox:factory-spec:item9", { kind: "spec_approval" }),
      inboxItem("s", { kind: "setup_change" }),
      inboxItem("c", { kind: "conflict" }),
      inboxItem("t", { kind: "triage", notify: "automation" }),
      inboxItem("loop", {
        kind: "message",
        priority: "high",
        notify: "failure",
        title: "Factory loop paused",
      }),
      inboxItem("note", { kind: "message", notify: "factory" }),
      inboxItem("result", { kind: "automation_result", notify: "automation" }),
      inboxItem("gone", { kind: "question", status: "resolved" }),
      inboxItem("elsewhere", { kind: "question", projectId: "archived" }),
    );
    const kinds = Object.fromEntries((await rollup()).items.map((i) => [i.id, i.kind]));
    expect(kinds).toEqual({
      "inbox:q": "question",
      "inbox:a": "approval",
      "inbox:f": "failed_run",
      "factory:p1:item9": "spec",
      "inbox:s": "setup_change",
      "inbox:c": "conflict",
      "inbox:t": "triage",
      "inbox:loop": "blocker",
    });
  });

  it("lists factory stops, specs and held issues, and only counts what waits on you", async () => {
    const at = env.now.toISOString();
    env.factory.set(
      "p1",
      factoryView({
        needs: [
          {
            itemId: "f2",
            title: "Stopped",
            need: "retry_or_dismiss",
            label: "Retry or dismiss: stopped without a pull request",
            prNumber: null,
            issue: null,
            sessionId: null,
            createdAt: at,
            updatedAt: at,
            reason: "Build failed",
            specVersion: null,
          },
          {
            itemId: "f3",
            title: "Spec",
            need: "approve_spec",
            label: "Approve the spec",
            prNumber: null,
            issue: null,
            sessionId: null,
            createdAt: at,
            updatedAt: at,
            reason: null,
            specVersion: at,
          },
        ],
        held: [
          {
            issue: { number: 8, url: "https://github.com/acme/p1/issues/8", title: "Later" },
            itemId: null,
            kind: "recorded",
            reason: "Wait for the redesign",
            by: "user",
            since: at,
          },
        ],
      }),
    );
    const r = await rollup();
    const byId = Object.fromEntries(r.items.map((i) => [i.id, i]));
    expect(byId["factory:p1:f2"]).toMatchObject({
      kind: "factory_stopped",
      state: "failed",
      needsYou: true,
    });
    expect(byId["factory:p1:f2"]?.actions.map((a) => a.kind)).toEqual(["retry", "dismiss", "open"]);
    expect(byId["factory:p1:f3"]).toMatchObject({ kind: "spec", refs: { specVersion: at } });
    expect(byId["held:p1:8"]).toMatchObject({
      kind: "held_issue",
      needsYou: false,
      priority: "low",
    });
    // The factory stop is a Blocker; the spec and the held issue are Held, so Blockers never
    // exceed Needs you.
    expect(r.projects[0]?.stats).toMatchObject({ blockers: 1, held: 2, failures: 1, needsYou: 2 });
    expect(await env.service.count()).toEqual({ needsYou: 2, total: 3 });
  });

  it("works out a pull request's state and whether it waits on you", async () => {
    env.prs.set("p1", [
      pr("p1", 1),
      pr("p1", 2, { mergeable: "conflicting" }),
      pr("p1", 3, {
        checks: { state: "pending", total: 2, passed: 1, failed: 0, pending: 1, checks: [] },
      }),
      pr("p1", 4, { state: "draft" }),
      pr("p1", 5),
    ]);
    env.factory.set("p1", factoryView({ activePrs: new Set([5]) }));
    const r = await rollup();
    const state = Object.fromEntries(r.items.map((i) => [i.pr?.number, [i.state, i.needsYou]]));
    expect(state).toEqual({
      1: ["ready", true],
      2: ["conflicts", true],
      3: ["checks_pending", false],
      5: ["in_progress", false],
    });
    expect(r.projects[0]?.stats).toMatchObject({ openPrs: 4, ready: 1, failing: 1 });
  });

  it("never offers a merge for an upstream sync, and leads to the owner's decision", async () => {
    env.prs.set("p1", [pr("p1", 61, { headBranch: "sync/2026-11-28" })]);
    env.sessions.push(session("s-review", { role: "agent" }));
    env.transcript.set(
      "s-review/it-1",
      questionItem("it-1", `Merge sync pull request #61 at head ${"6".repeat(40)}? Yes or no.`, [
        "Yes",
        "No",
      ]),
    );
    env.inbox.push(
      inboxItem("decide", { kind: "question", sessionId: "s-review", itemId: "it-1" }),
    );
    const r = await rollup();
    const sync = r.items.find((i) => i.id === "pr:p1:61");
    expect(sync?.kind).toBe("sync_pull_request");
    expect(sync?.actions.map((a) => a.kind)).toEqual(["sync_decision", "open"]);
    expect(sync?.links.find((l) => l.kind === "inbox")?.to).toBe("/inbox?item=decide");
    expect(sync?.assessment.confidence?.value).toBeLessThanOrEqual(10);
    // The decision question itself gets no shortcut.
    const question = r.items.find((i) => i.id === "inbox:decide");
    expect(question?.recommendation).toBeNull();
    expect(question?.actions.map((a) => a.kind)).not.toContain("take_recommendation");
  });

  it("finds a question's recommendation: labelled, or a manager's first option", async () => {
    env.sessions.push(session("s-agent"), session("s-pm", { role: "pm" }));
    env.transcript.set(
      "s-agent/i1",
      questionItem("i1", "Which store?", ["Postgres", "SQLite (Recommended)"]),
    );
    env.transcript.set("s-agent/i2", questionItem("i2", "Which colour?", ["Red", "Blue"]));
    env.transcript.set("s-pm/i3", questionItem("i3", "Ship it now?", ["Ship now", "Wait"]));
    env.inbox.push(
      inboxItem("q1", { kind: "question", sessionId: "s-agent", itemId: "i1" }),
      inboxItem("q2", { kind: "question", sessionId: "s-agent", itemId: "i2" }),
      inboxItem("q3", { kind: "question", sessionId: "s-pm", itemId: "i3" }),
    );
    const r = await rollup();
    const rec = Object.fromEntries(r.items.map((i) => [i.id, i.recommendation]));
    expect(rec["inbox:q1"]).toMatchObject({ option: "SQLite (Recommended)", why: "labelled" });
    expect(rec["inbox:q2"]).toBeNull();
    expect(rec["inbox:q3"]).toMatchObject({ option: "Ship now", why: "first_option_from_manager" });
    expect(r.items.find((i) => i.id === "inbox:q2")?.actions[0]?.kind).toBe("answer");
  });

  it("redacts secrets in titles", async () => {
    env.inbox.push(
      inboxItem("x", { kind: "question", title: "Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 ?" }),
    );
    const r = await rollup();
    expect(JSON.stringify(r)).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("leaves archived projects out and counts running sessions", async () => {
    env.projects.push(project("p2", { archivedAt: env.now.toISOString() }));
    env.sessions.push(session("r1", { status: "running" }), session("r2", { status: "waiting" }));
    const r = await rollup();
    expect(r.projects.map((p) => p.projectId)).toEqual(["p1"]);
    expect(r.projects[0]?.stats.running).toBe(1);
  });

  it("rolls up 10 projects and 400 items, each project's figures adding up", async () => {
    env.projects = Array.from({ length: 10 }, (_, i) => project(`p${i}`));
    for (let p = 0; p < 10; p++) {
      env.prs.set(
        `p${p}`,
        Array.from({ length: 20 }, (_, n) => pr(`p${p}`, n + 1)),
      );
      for (let q = 0; q < 20; q++) env.inbox.push(inboxItem(`q${p}-${q}`, { projectId: `p${p}` }));
    }
    const r = await rollup();
    expect(r.items).toHaveLength(400);
    for (const line of r.projects) {
      expect(line.stats).toMatchObject({ openPrs: 20, ready: 20, questions: 20, needsYou: 40 });
    }
  });
});

describe("dashboard rollup: briefs", () => {
  beforeEach(() => {
    env.prs.set("p1", [pr("p1", 12)]);
  });

  it("shows the facts first, then the model's brief once written, and reuses it for the same content", async () => {
    env.model = modelReply({ confidenceDelta: -5 });
    const first = await itemOf("pr:p1:12");
    expect(first?.assessment.summary.source).toBe("facts");
    expect(first?.pending).toBe(true);
    await settle();
    const second = await itemOf("pr:p1:12");
    expect(second?.assessment.summary.source).toBe("model");
    expect(second?.assessment.confidence?.modelDelta).toBe(-5);
    expect(second?.pending).toBe(false);
    const calls = env.calls.filter((c) => c.name === "complete").length;
    await settle();
    expect(env.calls.filter((c) => c.name === "complete").length).toBe(calls);
  });

  it("writes it again when the head changes, or on Refresh", async () => {
    env.model = modelReply();
    await settle();
    const briefs = () => env.calls.filter((c) => c.name === "complete").length;
    const before = briefs();
    env.prs.set("p1", [pr("p1", 12, { headSha: "b".repeat(40) })]);
    await settle();
    expect(briefs()).toBeGreaterThan(before);
    const after = briefs();
    env.service.refresh("pr:p1:12");
    await settle();
    expect(briefs()).toBe(after + 1);
  });

  it("reads a new head's files once, in the background", async () => {
    env.files.set("p1:12", [{ path: "src/a.ts", status: "modified", additions: 10, deletions: 2 }]);
    const unread = await itemOf("pr:p1:12");
    expect(unread?.pr?.changedFiles).toBeNull();
    await env.service.assessor.drain();
    const read = await itemOf("pr:p1:12");
    expect(read?.pr).toMatchObject({ changedFiles: 1, additions: 10, deletions: 2 });
    await env.service.assessor.drain();
    expect(env.calls.filter((c) => c.name === "prFiles")).toHaveLength(1);
  });

  it("stops at the daily cap and says so", async () => {
    env.model = modelReply();
    env.service.setSettings({ summaries: { enabled: true, dailyCap: 1 } });
    env.prs.set("p1", [pr("p1", 12), pr("p1", 13)]);
    await settle();
    expect(env.calls.filter((c) => c.name === "complete")).toHaveLength(1);
    const r = await rollup();
    expect(r.summaries).toMatchObject({ usedToday: 1, dailyCap: 1, model: "capped" });
    expect(r.items.filter((i) => i.assessment.summary.source === "facts").length).toBeGreaterThan(
      0,
    );
  });

  it("writes nothing when switched off, or with no model, and falls back to the facts", async () => {
    env.service.setSettings({ summaries: { enabled: false, dailyCap: 40 } });
    let r = await rollup();
    await env.service.assessor.drain();
    expect(r.summaries.model).toBe("off");
    expect(env.calls.filter((c) => c.name === "complete")).toHaveLength(0);
    env.service.setSettings({ summaries: { enabled: true, dailyCap: 40 } });
    env.modelAvailable = false;
    r = await rollup();
    await env.service.assessor.drain();
    expect(r.summaries.model).toBe("none");
    expect(r.items[0]?.assessment.summary.source).toBe("facts");
    expect(env.calls.filter((c) => c.name === "complete")).toHaveLength(0);
  });

  it("keeps the facts when the model answers nothing, and waits before trying again", async () => {
    env.model = null;
    await settle();
    const r = await rollup();
    expect(r.summaries.model).toBe("none");
    expect(r.items[0]?.assessment.summary.source).toBe("facts");
  });

  it("starts empty from a corrupt file, sets it aside and says so", async () => {
    writeFileSync(env.file, "{ not json");
    const fresh = env.restart();
    const r = DashboardRollup.parse(await fresh.rollup());
    expect(r.storage.ok).toBe(false);
    expect(r.storage.message).toMatch(/couldn't be read/);
    expect(readdirSync(env.dir).some((f) => f.includes(".corrupt-"))).toBe(true);
    expect(JSON.parse(readFileSync(env.file, "utf8")).version).toBe(1);
  });
});
