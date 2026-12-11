import type { DashboardActionRequest } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ServiceError } from "../src/services/errors";
import {
  approvalItem,
  createDashboardEnv,
  type DashboardEnv,
  factoryView,
  inboxItem,
  pr,
  questionItem,
  session,
  withFiles,
} from "./support/dashboard-env";

let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const act = (req: DashboardActionRequest, remote = false) => env.service.act(req, remote);

async function refusal(req: DashboardActionRequest, remote = false): Promise<string> {
  try {
    await act(req, remote);
  } catch (error) {
    if (error instanceof ServiceError) return `${error.status} ${error.code}`;
    throw error;
  }
  throw new Error("the action went through");
}

const HEAD = "12".padEnd(40, "a");

/** The fingerprint of what the page shows for the pull request now. */
const seenOf = async (id: string) =>
  (await env.service.rollup()).items.find((i) => i.id === id)?.pr?.fingerprint;

describe("dashboard actions: merge", () => {
  let SEEN: string | undefined;
  beforeEach(async () => {
    env.prs.set("p1", [pr("p1", 12)]);
    await withFiles(env, "p1", 12);
    SEEN = await seenOf("pr:p1:12");
  });

  it("merges with the head and the facts the person saw", async () => {
    expect(await act({ itemId: "pr:p1:12", action: "merge", head: HEAD, seen: SEEN })).toEqual({
      ok: true,
      message: "Merged PR #12.",
    });
    // A merge commit: how this fork lands pull requests (D1).
    expect(env.calls).toContainEqual({ name: "merge", args: ["p1", 12, HEAD, "merge"] });
  });

  it("refuses a head that changed, and a merge without one", async () => {
    expect(
      await refusal({ itemId: "pr:p1:12", action: "merge", head: "b".repeat(40), seen: SEEN }),
    ).toBe("409 head_changed");
    expect(await refusal({ itemId: "pr:p1:12", action: "merge" })).toBe("409 head_required");
    expect(env.calls.filter((c) => c.name === "merge")).toEqual([]);
  });

  it("says so when GitHub doesn't merge", async () => {
    env.mergeRefuses = true;
    expect(await refusal({ itemId: "pr:p1:12", action: "merge", head: HEAD, seen: SEEN })).toBe(
      "409 not_merged",
    );
  });

  it("never merges an upstream sync, whatever is sent", async () => {
    env.prs.set("p1", [pr("p1", 61, { headBranch: "sync/2026-11-28" })]);
    const head = "61".padEnd(40, "a");
    expect(await refusal({ itemId: "pr:p1:61", action: "merge", head })).toBe("409 sync_no_merge");
    expect(await refusal({ itemId: "pr:p1:61", action: "sync_decision" })).toBe("409 not_offered");
    expect(env.calls.filter((c) => c.name === "merge")).toEqual([]);
  });

  it("refuses an item that is gone and an action it doesn't offer", async () => {
    expect(await refusal({ itemId: "pr:p1:99", action: "merge", head: HEAD })).toBe(
      "404 not_found",
    );
    expect(await refusal({ itemId: "pr:p1:12", action: "approve" })).toBe("409 not_offered");
    expect(await refusal({ itemId: "pr:p1:12", action: "open" })).toBe("409 not_offered");
    env.prs.set("p1", [pr("p1", 12, { mergeable: "conflicting" })]);
    expect(await refusal({ itemId: "pr:p1:12", action: "merge", head: HEAD })).toBe(
      "409 not_offered",
    );
  });

  it("lets another device merge, as the pull request page does", async () => {
    expect(
      await act({ itemId: "pr:p1:12", action: "merge", head: HEAD, seen: SEEN }, true),
    ).toMatchObject({ ok: true });
  });
});

describe("dashboard actions: questions and approvals", () => {
  beforeEach(() => {
    env.sessions.push(session("s-pm", { role: "pm" }), session("s-agent"));
    env.transcript.set("s-pm/i1", questionItem("i1", "Ship it now?", ["Ship now", "Wait"]));
    env.inbox.push(
      inboxItem("q1", { kind: "question", sessionId: "s-pm", itemId: "i1" }),
      inboxItem("a1", {
        kind: "approval",
        sessionId: "s-agent",
        itemId: "ap1",
        requestId: "req-ap1",
      }),
    );
    env.transcript.set("s-agent/ap1", approvalItem("ap1"));
  });

  it("applies exactly the recommendation shown", async () => {
    await act({ itemId: "inbox:q1", action: "take_recommendation", recommendation: "Ship now" });
    expect(env.calls).toContainEqual({
      name: "resolveInbox",
      args: [
        "q1",
        { status: "resolved", response: { kind: "answer", answers: { "q-i1": ["Ship now"] } } },
      ],
    });
  });

  it("refuses a recommendation that isn't the one there now", async () => {
    expect(
      await refusal({ itemId: "inbox:q1", action: "take_recommendation", recommendation: "Wait" }),
    ).toBe("409 recommendation_changed");
    env.transcript.set("s-pm/i1", questionItem("i1", "Ship it now?", ["Wait", "Ship now"]));
    expect(
      await refusal({
        itemId: "inbox:q1",
        action: "take_recommendation",
        recommendation: "Ship now",
      }),
    ).toBe("409 recommendation_changed");
    expect(env.calls.filter((c) => c.name === "resolveInbox")).toEqual([]);
  });

  it("approves once or denies", async () => {
    await act({ itemId: "inbox:a1", action: "approve" });
    await act({ itemId: "inbox:a1", action: "deny" });
    const decisions = env.calls
      .filter((c) => c.name === "resolveInbox")
      .map((c) => (c.args[1] as { response: { decision: string } }).response.decision);
    expect(decisions).toEqual(["allow_once", "deny"]);
  });

  it("never dismisses a question or an approval (the agent would wait forever)", async () => {
    expect(await refusal({ itemId: "inbox:q1", action: "dismiss" })).toBe("409 not_offered");
    expect(await refusal({ itemId: "inbox:a1", action: "dismiss" })).toBe("409 not_offered");
  });
});

describe("dashboard actions: failures, specs, holds, setup", () => {
  const at = new Date().toISOString();

  it("retries and dismisses a failed run through the inbox", async () => {
    env.inbox.push(inboxItem("f1", { kind: "run_failed", notify: "failure", sessionId: "s1" }));
    await act({ itemId: "inbox:f1", action: "retry" });
    await act({ itemId: "inbox:f1", action: "dismiss" });
    expect(env.calls.map((c) => c.name)).toEqual(["retryInbox", "resolveInbox"]);
  });

  it("retries and dismisses stopped factory work through the factory", async () => {
    env.factory.set(
      "p1",
      factoryView({
        needs: [
          {
            itemId: "w1",
            title: "Stopped",
            need: "retry_or_dismiss",
            label: "Retry or dismiss",
            prNumber: null,
            issue: null,
            sessionId: null,
            createdAt: at,
            updatedAt: at,
            reason: null,
            specVersion: null,
          },
        ],
      }),
    );
    await act({ itemId: "factory:p1:w1", action: "retry" });
    await act({ itemId: "factory:p1:w1", action: "dismiss" });
    expect(env.calls).toEqual([
      { name: "retryFactory", args: ["p1", "w1"] },
      { name: "dismissFactory", args: ["p1", "w1"] },
    ]);
  });

  it("approves only the spec version shown", async () => {
    env.factory.set(
      "p1",
      factoryView({
        needs: [
          {
            itemId: "w2",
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
      }),
    );
    expect(
      await refusal({
        itemId: "factory:p1:w2",
        action: "approve_spec",
        specVersion: new Date(0).toISOString(),
      }),
    ).toBe("409 spec_changed");
    await act({ itemId: "factory:p1:w2", action: "approve_spec", specVersion: at });
    expect(env.calls).toEqual([{ name: "approveSpec", args: ["p1", "w2", at] }]);
  });

  it("releases a hold and allows setup commands", async () => {
    env.factory.set(
      "p1",
      factoryView({
        held: [
          {
            issue: { number: 8, url: "https://github.com/acme/p1/issues/8", title: "Later" },
            itemId: null,
            kind: "recorded",
            reason: null,
            by: "user",
            since: at,
          },
        ],
      }),
    );
    env.inbox.push(inboxItem("s1", { kind: "setup_change" }));
    await act({ itemId: "held:p1:8", action: "release_hold" });
    // Changed setup commands are allowed in the inbox, which shows the list: never from here.
    expect(await refusal({ itemId: "inbox:s1", action: "run_setup" })).toBe("409 not_offered");
    await act({ itemId: "inbox:s1", action: "dismiss" });
    expect(env.calls).toEqual([
      { name: "releaseHold", args: ["p1", 8] },
      { name: "resolveInbox", args: ["s1", { status: "dismissed" }] },
    ]);
  });
});
