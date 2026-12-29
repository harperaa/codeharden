import { DASHBOARD_NO_PROJECT, DashboardRollup } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODEL_RETRY_MS } from "../src/harden/dashboard/assessor";
import { changedPathsOf } from "../src/harden/dashboard/files";
import { FILE_PATHS_MAX } from "../src/harden/dashboard/store";
import {
  createDashboardEnv,
  type DashboardEnv,
  inboxItem,
  modelReply,
  pr,
  questionItem,
  session,
  withFiles,
} from "./support/dashboard-env";

/** Regressions for the first review of the Dashboard (PR #71). */
let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const rollup = async () => DashboardRollup.parse(await env.service.rollup());
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await env.service.rollup();
    await env.service.assessor.drain();
  }
};
const briefs = () => env.calls.filter((c) => c.name === "complete").length;

describe("dashboard review fixes", () => {
  it("lists the orchestrator's questions, which have no project, on a line of their own", async () => {
    env.sessions.push(session("s-orch", { role: "orchestrator", projectId: null }));
    env.inbox.push(inboxItem("q-orch", { kind: "question", projectId: null, sessionId: "s-orch" }));
    const r = await rollup();
    const item = r.items.find((i) => i.id === "inbox:q-orch");
    expect(item?.projectId).toBe(DASHBOARD_NO_PROJECT);
    expect(item?.links.some((l) => l.kind === "project")).toBe(false);
    expect(r.projects.find((p) => p.projectId === DASHBOARD_NO_PROJECT)?.stats).toMatchObject({
      questions: 1,
      needsYou: 1,
    });
    expect(await env.service.count()).toEqual({ needsYou: 1, total: 1 });
    // No line for it when nothing is there, and it never enters the trend's snapshots.
    expect(env.service.store.snapshots().some((s) => s.projectId === DASHBOARD_NO_PROJECT)).toBe(
      false,
    );
  });

  it("does not write a brief that was written meanwhile", async () => {
    env.model = modelReply();
    env.inbox.push(inboxItem("q1", { kind: "question" }));
    await env.service.rollup(); // queues the brief
    const queued = env.service.store.assessment("inbox:q1");
    expect(queued).toBeNull();
    // Another path wrote the same item and hash before the queued copy ran.
    const r = await rollup();
    const hash = (
      env.service.assessor as unknown as { briefs: Map<string, { hash: string }> }
    ).briefs.get("inbox:q1")?.hash;
    expect(r.items[0]?.pending).toBe(true);
    env.service.store.putAssessment("inbox:q1", {
      hash: hash ?? "",
      at: env.now.toISOString(),
      model: null,
    });
    await env.service.assessor.drain();
    expect(briefs()).toBe(0);
  });

  it("does not cache a call no model answered, and asks again after the pause", async () => {
    env.model = null;
    env.inbox.push(inboxItem("q1", { kind: "question" }));
    await settle();
    expect(briefs()).toBe(1);
    expect(env.service.store.assessment("inbox:q1")).toBeNull();
    expect((await rollup()).summaries.model).toBe("none");
    env.model = modelReply();
    env.now = new Date(env.now.getTime() + MODEL_RETRY_MS + 1_000);
    await settle();
    expect(briefs()).toBe(2);
    expect((await rollup()).items[0]?.assessment.summary.source).toBe("model");
  });

  it("keeps a head's files only when they were read at that head", async () => {
    env.prs.set("p1", [pr("p1", 12)]);
    env.files.set("p1:12", [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 1 }]);
    await env.service.rollup(); // queues the files of head A
    // Pushed before the read: GitHub answers with head B's files.
    const moved = { ...pr("p1", 12, { headSha: "b".repeat(40) }) };
    env.prs.set("p1", [moved]);
    await env.service.assessor.drain();
    const headA = pr("p1", 12).headSha ?? "";
    expect(env.service.store.files(`p1:12:${headA}`)).toBeNull();
    await settle(); // the new head is asked for and kept
    expect(env.service.store.files(`p1:12:${"b".repeat(40)}`)?.changedFiles).toBe(1);
  });

  it("keeps sensitive paths past the cut and caps a list that was cut", () => {
    const many = Array.from({ length: FILE_PATHS_MAX + 5 }, (_, i) => ({
      path: `src/f${i}.ts`,
      status: "modified",
      additions: 1,
      deletions: 0,
    }));
    const stored = changedPathsOf([
      ...many,
      { path: "scripts/harden/release.sh", status: "modified", additions: 1, deletions: 0 },
    ]);
    expect(stored.truncated).toBe(true);
    expect(stored.paths).toHaveLength(FILE_PATHS_MAX);
    expect(stored.paths[0]).toBe("scripts/harden/release.sh");
  });

  it("applies the truncated-list cap", async () => {
    env.prs.set("p1", [pr("p1", 12)]);
    env.files.set(
      "p1:12",
      Array.from({ length: FILE_PATHS_MAX + 1 }, (_, i) => ({
        path: `src/f${i}.ts`,
        status: "modified",
        additions: 1,
        deletions: 0,
      })),
    );
    await settle();
    const score = (await rollup()).items[0]?.assessment;
    expect(score?.confidence?.caps).toContainEqual(
      expect.objectContaining({ id: "files_truncated", limit: 30 }),
    );
    expect(score?.confidence?.value).toBeLessThanOrEqual(30);
    expect(score?.risk?.value).toBeGreaterThanOrEqual(70);
  });

  it("offers a recommendation only when the option shown is the option sent", async () => {
    env.sessions.push(session("s-pm", { role: "pm" }));
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    env.transcript.set(
      "s-pm/i1",
      questionItem("i1", "Which key?", [`Use ${secret} (Recommended)`, "Other"]),
    );
    env.transcript.set(
      "s-pm/i2",
      questionItem("i2", "Which plan?", [`${"x".repeat(301)}`, "Short"]),
    );
    env.inbox.push(
      inboxItem("q1", { kind: "question", sessionId: "s-pm", itemId: "i1" }),
      inboxItem("q2", { kind: "question", sessionId: "s-pm", itemId: "i2" }),
    );
    const r = await rollup();
    // Redaction would change the labelled option: no recommendation, and not the first option either.
    expect(r.items.find((i) => i.id === "inbox:q1")?.recommendation).toBeNull();
    // Too long to show whole: no recommendation.
    expect(r.items.find((i) => i.id === "inbox:q2")?.recommendation).toBeNull();
    expect(r.items.find((i) => i.id === "inbox:q2")?.actions[0]?.kind).toBe("answer");
  });

  it("never calls a pull request ready when no check ran or GitHub hasn't confirmed a clean merge", async () => {
    env.prs.set("p1", [
      pr("p1", 1, {
        checks: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
      }),
      pr("p1", 2, { mergeable: "unknown" }),
    ]);
    await withFiles(env, "p1", 1);
    await withFiles(env, "p1", 2);
    const r = await rollup();
    for (const item of r.items) {
      expect(item.state).toBe("waiting");
      expect(item.needsYou).toBe(true);
    }
    const kinds = (n: number) =>
      r.items.find((i) => i.pr?.number === n)?.actions.map((a) => a.kind);
    // No check ran: the missing-checks cap applies, so no Merge here at all, and the row says why.
    expect(kinds(1)).not.toContain("merge");
    expect(r.items.find((i) => i.pr?.number === 1)?.note).toMatch(/no check passed/i);
    // Checks passed, GitHub just hasn't said: no Merge until it has (review 2, N5), and the row
    // says why.
    expect(kinds(2)).not.toContain("merge");
    expect(r.items.find((i) => i.pr?.number === 2)?.note).toMatch(/GitHub hasn't said yet/);
    expect(r.projects[0]?.stats.ready).toBe(0);
  });

  it("writes the brief again when what it is made from changes, the author's trust included", async () => {
    env.model = modelReply();
    env.viewer = null; // the author ("owner") is not trusted
    env.prs.set("p1", [pr("p1", 12)]);
    env.files.set("p1:12", [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 1 }]);
    await settle();
    const first = briefs();
    expect(first).toBe(1);
    env.viewer = "owner"; // now trusted: the brief's facts differ
    await settle();
    expect(briefs()).toBe(2);
  });
});
