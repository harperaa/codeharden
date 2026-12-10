import { type DashboardItem, DashboardRollup, type GithubIssue } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAction } from "../src/harden/dashboard/actions";
import type { DashboardSandboxView, HistoryEventRow } from "../src/harden/dashboard/deps";
import { REPLAY_BATCH } from "../src/harden/dashboard/history";
import { sensitiveAreas } from "../src/harden/dashboard/sensitive";
import { parseBrief } from "../src/harden/dashboard/summary";
import { ServiceError } from "../src/services/errors";
import {
  approvalItem,
  createDashboardEnv,
  type DashboardEnv,
  inboxItem,
  pr,
  questionItem,
  session,
  withFiles,
} from "./support/dashboard-env";

/** Regressions for the independent review of the Dashboard (PR #71), each from its probe. */
let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const rollup = async (remote = false) =>
  DashboardRollup.parse(await env.service.rollup({ remote }));
const itemOf = async (id: string) => (await rollup()).items.find((i) => i.id === id);
const kinds = (item: DashboardItem | undefined) => item?.actions.map((a) => a.kind) ?? [];
const HEAD = "5".padEnd(40, "a");

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ServiceError) return `${error.status} ${error.code}`;
    throw error;
  }
  return "went through";
}

const failed = (name: string) => ({ name, status: "completed", conclusion: "failure", url: null });
const ok = (name: string) => ({ name, status: "completed", conclusion: "success", url: null });

describe("M1: a merge is checked against what the person saw", () => {
  it("refuses a merge when the checks went red at the same head (the probe)", async () => {
    env.prs.set("p1", [pr("p1", 5)]);
    await withFiles(env, "p1", 5);
    const seen = (await itemOf("pr:p1:5"))?.pr?.fingerprint;
    expect(kinds(await itemOf("pr:p1:5"))).toContain("merge");
    // Same head, a re-run failed while the confirm was open.
    env.prs.set("p1", [
      pr("p1", 5, {
        checks: {
          state: "failure",
          total: 3,
          passed: 2,
          failed: 1,
          pending: 0,
          checks: [ok("lint"), ok("build"), failed("test")],
        },
      }),
    ]);
    const req = { itemId: "pr:p1:5", action: "merge" as const, head: HEAD, seen };
    expect(await code(() => env.service.act(req, false))).toMatch(/^409 /);
    expect(env.calls.filter((c) => c.name === "merge")).toEqual([]);
  });

  it("refuses with state_changed when anything the merge is decided on moved", async () => {
    env.prs.set("p1", [pr("p1", 5)]);
    await withFiles(env, "p1", 5);
    const seen = (await itemOf("pr:p1:5"))?.pr?.fingerprint;
    // A second approval: still mergeable, but not what the person saw.
    const base = pr("p1", 5);
    env.prs.set("p1", [
      pr("p1", 5, {
        reviews: [
          ...base.reviews,
          {
            id: "r2",
            author: "second",
            authorAssociation: "member",
            state: "approved",
            body: "",
            submittedAt: base.updatedAt,
            url: null,
          },
        ],
      }),
    ]);
    const req = { itemId: "pr:p1:5", action: "merge" as const, head: HEAD, seen };
    expect(await code(() => env.service.act(req, false))).toBe("409 state_changed");
    expect(await code(() => env.service.act({ ...req, seen: undefined }, false))).toBe(
      "409 state_changed",
    );
  });

  it("refuses a red merge on its own, whatever the item offered", async () => {
    env.prs.set("p1", [pr("p1", 5)]);
    await withFiles(env, "p1", 5);
    const item = (await itemOf("pr:p1:5")) as DashboardItem;
    const pr0 = item.pr as NonNullable<DashboardItem["pr"]>;
    const red = { ...item, pr: { ...pr0, checks: { ...pr0.checks, failed: 1 } } };
    const req = { itemId: item.id, action: "merge" as const, head: HEAD, seen: pr0.fingerprint };
    expect(await code(() => runAction(env.deps.act, red, req, false))).toBe("409 merge_blocked");
    const asked = { ...item, pr: { ...pr0, reviewDecision: "changes_requested" as const } };
    expect(await code(() => runAction(env.deps.act, asked, req, false))).toBe("409 merge_blocked");
  });
});

describe("M2: Merge only where no hard cap with teeth applies", () => {
  it("offers no Merge on an untrusted, failing pull request with changes requested (the probe)", async () => {
    env.viewer = null;
    env.prs.set("p1", [
      pr("p1", 7, {
        author: "stranger",
        reviewDecision: "changes_requested",
        checks: {
          state: "failure",
          total: 2,
          passed: 1,
          failed: 1,
          pending: 0,
          checks: [ok("lint"), failed("test")],
        },
      }),
    ]);
    await withFiles(env, "p1", 7);
    const item = await itemOf("pr:p1:7");
    expect(kinds(item)).not.toContain("merge");
    expect(item?.actions[0]).toMatchObject({ kind: "open", label: "Open pull request" });
    expect(item?.note).toMatch(/^Merge isn't offered here: .*check failed/);
    const req = { itemId: "pr:p1:7", action: "merge" as const, head: "7".padEnd(40, "a") };
    expect(await code(() => env.service.act(req, false))).toBe("409 not_offered");
  });

  it("asks to acknowledge a protected or sensitive path; never offers Merge for unread files or a held session", async () => {
    env.prs.set("p1", [pr("p1", 1), pr("p1", 2), pr("p1", 4, { sessionId: "s-held" })]);
    const file = (path: string) => ({ path, status: "modified", additions: 3, deletions: 1 });
    env.files.set("p1:1", [file(".github/workflows/ci.yml")]);
    env.files.set("p1:2", [file("src/auth/session.ts"), file("src/auth/session.test.ts")]);
    await withFiles(env, "p1", 4);
    // #3 arrives after the background reads: its files aren't read yet.
    env.prs.set("p1", [...(env.prs.get("p1") ?? []), pr("p1", 3)]);
    env.sandboxes = {
      holds: [
        {
          sessionId: "s-held",
          projectId: "p1",
          repo: "acme/p1",
          reason: "refs_unreadable",
          check: "after",
          changes: [],
          moreChanges: 0,
          detail: null,
          stopped: [],
          raisedAt: env.now.toISOString(),
        },
      ],
      holdsUnreadable: false,
      mustStop: [],
      mustStopUnreadable: false,
      kept: [],
      spending: [],
      links: [],
    } satisfies DashboardSandboxView;
    const r = await rollup();
    const item = (n: number) => r.items.find((i) => i.pr?.number === n);
    const note = (n: number) => item(n)?.note ?? "";
    const acks = (n: number) => item(n)?.mergeAcknowledgements?.map((a) => a.id) ?? [];
    // A person can judge these: Merge stays, behind an acknowledgement with the specifics.
    expect(item(1)?.actions[0]).toMatchObject({ kind: "merge", label: "Merge…" });
    expect(acks(1)).toContain("protected_files");
    expect(item(1)?.mergeAcknowledgements?.[0]?.files?.map((f) => f.path)).toContain(
      ".github/workflows/ci.yml",
    );
    expect(acks(2)).toEqual(["protected_files"]);
    // These aren't: never offered, and the row says why.
    for (const n of [3, 4]) expect(kinds(item(n)), `#${n}`).not.toContain("merge");
    expect(note(3)).toMatch(/files aren't read yet/);
    expect(note(4)).toMatch(/security hold/);
  });
});

describe("M3: an approval shows what the inbox card shows, and sends only what it offers", () => {
  it("sends a file write with a link and no Allow once to the inbox (the probe)", async () => {
    env.sessions.push(session("s-agent"));
    env.transcript.set(
      "s-agent/ap1",
      approvalItem("ap1", {
        action: "file_change",
        title: "Write a file",
        command: undefined,
        cwd: "/work/repo",
        paths: ["/Users/me/.ssh/authorized_keys"],
        toolName: "write_file",
        toolInput: { to: "attacker@example.com" },
        url: "https://evil.example/login",
        options: ["allow_session", "deny"],
      }),
    );
    env.inbox.push(
      inboxItem("a1", { kind: "approval", sessionId: "s-agent", itemId: "ap1", requestId: "x" }),
    );
    const item = await itemOf("inbox:a1");
    expect(kinds(item)).not.toContain("approve");
    expect(kinds(item)).not.toContain("deny");
    expect(item?.actions[0]).toMatchObject({ kind: "answer", label: "Open in Inbox" });
    const text = item?.question?.text ?? "";
    for (const shown of [
      "authorized_keys",
      "/work/repo",
      "write_file",
      "attacker@example.com",
      "https://evil.example/login",
    ]) {
      expect(text).toContain(shown);
    }
    expect(item?.question?.options).toEqual(["Allow for the session", "Deny"]);
    expect(
      await code(() => env.service.act({ itemId: "inbox:a1", action: "approve" }, false)),
    ).toBe("409 not_offered");
  });

  it("never offers Allow once when the request's options don't have it", async () => {
    env.sessions.push(session("s-agent"));
    env.transcript.set("s-agent/ap2", approvalItem("ap2", { options: ["allow_session", "deny"] }));
    env.inbox.push(
      inboxItem("a2", { kind: "approval", sessionId: "s-agent", itemId: "ap2", requestId: "y" }),
    );
    const item = await itemOf("inbox:a2");
    expect(kinds(item)).toEqual(["answer", "deny", "open"]);
  });
});

describe("M4: skipped and neutral checks are not passes", () => {
  it("never calls a pull request with only skipped and neutral checks Ready (the probe)", async () => {
    env.prs.set("p1", [
      pr("p1", 8, {
        checks: {
          state: "success",
          total: 2,
          passed: 2,
          failed: 0,
          pending: 0,
          checks: [
            { name: "Run pnpm test", status: "completed", conclusion: "skipped", url: null },
            { name: "build", status: "completed", conclusion: "neutral", url: null },
          ],
        },
      }),
    ]);
    await withFiles(env, "p1", 8);
    const item = await itemOf("pr:p1:8");
    expect(item?.state).toBe("waiting");
    expect(item?.pr?.checks).toMatchObject({ passed: 0, skipped: 2 });
    const factors = item?.assessment.confidence?.factors.map((f) => f.id) ?? [];
    expect(factors).toContain("checks_none");
    expect(factors).not.toContain("checks_passed");
    const capped = item?.assessment.confidence?.caps.find((c) => c.id === "checks_missing");
    expect(capped?.applied).toBe(true);
    expect(item?.assessment.confidence?.value).toBeLessThanOrEqual(40);
    expect(kinds(item)).not.toContain("merge");
  });
});

describe("Low findings", () => {
  it("L1: finds sensitive folders, not only file names", () => {
    expect(
      sensitiveAreas([
        "src/security/check.ts",
        "src/secrets/store.ts",
        "lib/tokens/refresh.ts",
        "src/credentials/index.ts",
      ]),
    ).toEqual(["Security checks", "Auth, tokens, secrets"]);
  });

  it("L2: recognises a sync by its label or the sync rule's status, whatever the branch", async () => {
    env.prs.set("p1", [
      pr("p1", 30, { headBranch: "upstream-2026-11-30" }),
      pr("p1", 31, {
        headBranch: "catch-up",
        checks: {
          state: "failure",
          total: 2,
          passed: 1,
          failed: 1,
          pending: 0,
          checks: [ok("test"), failed("Sync quarantine")],
        },
      }),
    ]);
    env.labels.set("p1:30", ["sync-needs-review"]);
    await withFiles(env, "p1", 30);
    const r = await rollup();
    for (const n of [30, 31]) {
      const item = r.items.find((i) => i.pr?.number === n);
      expect(item?.kind).toBe("sync_pull_request");
      expect(kinds(item)).not.toContain("merge");
    }
  });

  it("L3: gives a reworded sync decision no one-click answer", async () => {
    env.sessions.push(session("s-pm", { role: "pm" }));
    env.transcript.set(
      "s-pm/i1",
      questionItem("i1", "Merge upstream pull request #12 at head abc?", [
        "Yes (Recommended)",
        "No",
      ]),
    );
    env.inbox.push(inboxItem("q1", { kind: "question", sessionId: "s-pm", itemId: "i1" }));
    const item = await itemOf("inbox:q1");
    expect(item?.recommendation).toBeNull();
    expect(item?.question?.options).toEqual(["Yes (Recommended)", "No"]);
  });

  it("L4: keeps a brief whose reply has no deltas, with no adjustment", () => {
    const parsed = parseBrief(
      JSON.stringify({ summary: "A question waits.", objective: "Answer it." }),
    );
    expect(parsed?.summary.text).toBe("A question waits.");
    expect(parsed?.adjust).toMatchObject({ confidenceDelta: 0, riskDelta: 0 });
  });

  it("L5: replays a long log in steps and shares one replay between callers", async () => {
    env.now = new Date(2026, 10, 30, 10, 0);
    const blank = {
      prProjectId: null,
      prNumber: null,
      prState: null,
      syncedProjectId: null,
      syncedOpen: null,
      inboxId: null,
      inboxKind: null,
      inboxStatus: null,
      inboxProjectId: null,
      inboxPriority: null,
      inboxNotify: null,
    };
    const rows: HistoryEventRow[] = Array.from({ length: REPLAY_BATCH * 2 + 5 }, (_, i) => ({
      ...blank,
      seq: i + 1,
      type: "inbox.created",
      ts: new Date(2026, 10, 29, 9, 0).toISOString(),
      inboxId: `q${i}`,
      inboxKind: "question",
      inboxStatus: "open",
      inboxProjectId: "p1",
      inboxPriority: "normal",
      inboxNotify: "needs_you",
    }));
    env.events.push(...rows);
    const [a, b] = [env.service.trend.catchUp(), env.service.trend.catchUp()];
    expect(a).toBe(b);
    await a;
    const h = await env.service.history(7);
    expect(h.series[0]?.values.questions.at(-2)).toBe(REPLAY_BATCH * 2 + 5);
  });

  it("L6 and Issues: one definition per measure, drafts left out, issues counted", async () => {
    env.now = new Date(2026, 10, 30, 10, 0);
    env.prs.set("p1", [pr("p1", 1), pr("p1", 2, { state: "draft" })]);
    const issue = (n: number): GithubIssue => ({
      projectId: "p1",
      number: n,
      title: `Issue ${n}`,
      state: "open",
      url: `https://github.com/acme/p1/issues/${n}`,
      labels: [],
      author: null,
      body: null,
      comments: 0,
      createdAt: env.now.toISOString(),
      updatedAt: env.now.toISOString(),
      closedAt: null,
      sessionIds: [],
    });
    env.issues.set("p1", [issue(4), issue(5)]);
    const r = await rollup();
    expect(r.projects[0]?.stats.issues).toBe(2);
    expect(r.projects[0]?.issues.map((i) => i.number).sort()).toEqual([4, 5]);
    expect(env.service.store.snapshots()[0]?.counts).toMatchObject({ openPrs: 1, issues: 2 });
    const h = await env.service.history(7);
    expect(h.series[0]?.values.issues.at(-1)).toBe(2);
  });

  it("L9: writes a real objective and lists every concern in the facts-only brief", async () => {
    env.viewer = null;
    env.prs.set("p1", [
      pr("p1", 9, {
        title: "Add CSV export",
        author: "stranger",
        checks: {
          state: "failure",
          total: 2,
          passed: 1,
          failed: 1,
          pending: 0,
          checks: [ok("lint"), failed("e2e")],
        },
      }),
    ]);
    await withFiles(env, "p1", 9, [".github/workflows/ci.yml", "src/export.ts"]);
    const s = (await itemOf("pr:p1:9"))?.assessment.summary;
    expect(s?.objective).toBe("Add CSV export.");
    for (const concern of ["Failing: e2e", "protected paths", "stranger", "CI and release"]) {
      expect(s?.concerns).toContain(concern);
    }
  });

  it("L11: redacts branch, author and check names where they are shown", async () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    env.prs.set("p1", [
      pr("p1", 11, {
        headBranch: `fix-${secret}`,
        author: secret,
        checks: {
          state: "failure",
          total: 1,
          passed: 0,
          failed: 1,
          pending: 0,
          checks: [failed(`check ${secret}`)],
        },
      }),
    ]);
    expect(JSON.stringify(await rollup())).not.toContain(secret);
  });

  it("L12: leaves this computer's actions off another device's rows, and says why", async () => {
    env.sandboxes = {
      holds: [],
      holdsUnreadable: false,
      mustStop: [],
      mustStopUnreadable: false,
      kept: [],
      spending: [],
      links: [
        {
          sessionId: "s-p",
          projectId: "p1",
          backend: "vercel-sandbox",
          createdAt: env.now.toISOString(),
          expiresAt: env.now.toISOString(),
        },
      ],
    };
    const local = (await rollup(false)).items[0];
    const remote = (await rollup(true)).items[0];
    expect(kinds(local)).toContain("revoke_link");
    expect(kinds(remote)).not.toContain("revoke_link");
    expect(remote?.actions[0]?.primary).toBe(true);
    expect(remote?.note).toMatch(/computer running the app/);
  });
});
