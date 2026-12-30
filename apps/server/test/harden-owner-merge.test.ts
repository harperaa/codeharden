import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { names } from "../src/harden/owner-grants/tools-merge";
import type { FakeCheck, FakePrFile } from "./support/fake-github";
import { createOwnerEnv, type OwnerEnv } from "./support/owner-env";

/**
 * `merge_pull_request` and `answer_approval`: a merge only at the exact head with green checks,
 * and a card only by the session's manager, once, and never one about a credential.
 */

let env: OwnerEnv;
beforeAll(async () => {
  env = await createOwnerEnv();
});
afterAll(() => env.close());
beforeEach(() => {
  for (const g of env.s.orchestration.ownerGrants.live()) {
    env.s.orchestration.ownerGrants.end(g.id, "user");
  }
  for (const i of env.told()) env.s.inbox.close(i, "resolved", null);
  env.answers.length = 0;
  env.wakes("orc");
  env.wakes("pm");
});

const HEAD = "a1".repeat(20);
const OTHER = "b2".repeat(20);
const check = (conclusion: FakeCheck["conclusion"]): FakeCheck => ({
  name: "CI result",
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
});
const file = (filename: string): FakePrFile => ({
  filename,
  status: "modified",
  additions: 3,
  deletions: 1,
});
const GREEN = [check("SUCCESS")];
type Pr = NonNullable<ReturnType<OwnerEnv["gh"]["addPr"]>["pr"]>;
const open = (pr: Partial<Pr> = {}, issue: { author?: string; title?: string } = {}) =>
  env.gh.addPr("feature", issue, {
    headSha: HEAD,
    checks: GREEN,
    files: [file("src/list.ts"), file("test/list.test.ts")],
    ...pr,
  }).number;
const merge = (number: number, rest: Record<string, unknown> = {}, who = "pm") =>
  env.call(who, "merge_pull_request", { number, head: HEAD, ...rest });
const isMerged = (number: number) => env.gh.issues.get(number)?.pr?.merged;
const mergeCalls = () => env.gh.requests.filter((r) => r.path.endsWith("/merge"));

describe("merging for the owner", () => {
  it("merges the exact head with green checks, and tells the owner", async () => {
    env.granted("pm", ["merge"]);
    const number = open();
    const res = await merge(number);
    expect(res.isError, res.text).toBe(false);
    expect(isMerged(number)).toBe(true);
    expect(mergeCalls().at(-1)?.body).toMatchObject({ sha: HEAD });
    expect(env.told()[0]?.title).toBe(`Done for you: Merged #${number}`);
  });

  it("does it for the orchestrator in the owner's own turn", async () => {
    const number = open();
    env.ownerSays("orc", `Please merge pull request ${number} now`);
    const claim = { projectId: env.projectId, instruction: `merge pull request ${number}` };
    expect((await merge(number, claim, "orc")).isError).toBe(false);
    expect(isMerged(number)).toBe(true);
  });

  it("refuses without the owner's word, and with a grant for something else", async () => {
    const number = open();
    expect((await merge(number)).text).toMatch(/no live grant/);
    env.granted("pm", ["settings", "release", "approvals"]);
    expect((await merge(number)).text).toMatch(/doesn't cover merging/);
    expect((await merge(number, {}, "worker")).isError).toBe(true);
    expect(isMerged(number)).toBe(false);
  });

  it("refuses a moved head, and every state that isn't green", async () => {
    env.granted("pm", ["merge", "protected_areas"]);
    const before = mergeCalls().length;
    const states: [Partial<Pr>, RegExp][] = [
      [{ headSha: OTHER }, /another head/],
      [{ checks: [check("SUCCESS"), check("FAILURE")] }, /a check failed/],
      [{ checks: [check("SUCCESS"), check(null)] }, /still running/],
      [{ checks: [] }, /no check passed/],
      [{ mergeable: "CONFLICTING" }, /conflicts/],
      [{ mergeable: "UNKNOWN" }, /hasn't said yet/],
      [{ draft: true }, /draft/],
      [
        {
          reviews: [
            {
              id: "1",
              author: "ann",
              state: "CHANGES_REQUESTED",
              body: "",
              submittedAt: "2026-11-01T00:00:00Z",
            },
          ],
        },
        /changes were requested/,
      ],
      [{ head: "sync/upstream-0.18" }, /upstream commits/],
    ];
    for (const [state, why] of states) {
      const number = open(state);
      const res = await merge(number);
      expect(res.isError, String(why)).toBe(true);
      expect(res.text).toMatch(why);
      expect(isMerged(number)).toBe(false);
    }
    expect(mergeCalls()).toHaveLength(before);
    expect(env.told()).toEqual([]);
  });

  it("needs protected areas for a protected file", async () => {
    const number = open({ files: [file(".github/workflows/ci.yml")] });
    env.granted("pm", ["merge"]);
    expect((await merge(number)).text).toMatch(/doesn't cover protected areas/);
    expect(isMerged(number)).toBe(false);
    env.granted("pm", ["merge", "protected_areas"]);
    expect((await merge(number)).isError).toBe(false);
    expect(env.told()[0]?.body).toContain(".github/workflows/ci.yml");
  });

  it("takes a number for a pull request only when it is written as one", () => {
    for (const said of [
      "Merge #3",
      "merge 3",
      "take PR 3",
      "pull request 3",
      "see /pull/3",
      "Ann's",
    ])
      expect(names(said, 3, "ann"), said).toBe(true);
    for (const said of ["Fix 3 bugs", "Merge #31", "release v3", "PR 13"])
      expect(names(said, 3, "stranger"), said).toBe(false);
  });

  it("leaves a stranger's pull request until the owner names it", async () => {
    const number = open({}, { author: "stranger" });
    env.granted("pm", ["merge"]);
    expect((await merge(number)).text).toMatch(/isn't on the project's trusted list/);
    env.ownerSays("pm", `Merge #${number} as well`);
    const res = await merge(number, { instruction: `Merge #${number} as well` });
    expect(res.isError, res.text).toBe(false);
  });
});

describe("answering a card for the owner", () => {
  const card = (session: string, patch: Record<string, unknown> = {}) =>
    env.ask(session, {
      kind: "approval_request",
      action: "command",
      title: "Run a command",
      command: "pnpm install",
      options: ["allow_once", "allow_session", "deny"],
      ...patch,
    });
  const answer = (inboxItemId: string, rest: Record<string, unknown> = {}, who = "pm") =>
    env.call(who, "answer_approval", { inboxItemId, decision: "allow_once", ...rest });

  it("allows once, as the manager and not as the user", async () => {
    env.granted("pm", ["approvals"]);
    expect((await answer(card("worker"))).isError).toBe(false);
    expect(env.answers).toMatchObject([
      {
        sessionId: "worker",
        by: "pm",
        response: { kind: "approval", decision: "allow_once", decidedBy: "pm" },
      },
    ]);
    expect(env.told()[0]?.body).toContain("Command: pnpm install");
  });

  it("is never a session's own card, nor another manager's", async () => {
    env.granted("pm", ["approvals"]);
    env.granted("orc", ["approvals"], true);
    for (const [who, of] of [
      ["pm", "pm"],
      ["orc", "orc"],
      ["orc", "pm"],
      ["pm", "orc"],
    ] as const) {
      expect((await answer(card(of), {}, who)).text, `${who} on ${of}`).toMatch(
        /manager's own session/,
      );
    }
    expect((await answer(card("worker"), {}, "worker")).isError).toBe(true);
    expect(env.answers).toEqual([]);
  });

  it("stays with the owner when it is about a credential, a sign-in or their own review", async () => {
    env.granted("pm", ["approvals", "release", "deploy", "merge", "protected_areas"]);
    const cards: Record<string, unknown>[] = [
      { action: "secrets", command: "cat .env" },
      { url: "https://example.com/sign-in" },
      { command: "cat .env.production" },
      { reason: "Reads the API key" },
      { command: "gh pr merge 12 --admin" },
      { command: "scripts/harden/sync-merge.sh merge 12 --head abc" },
      { command: "gh api repos/acme/widgets/actions/runs/1/pending_deployments -f state=approved" },
      { command: "gh secret set TOKEN" },
      { command: `echo ${"push ".repeat(5000)}` },
    ];
    for (const patch of cards) {
      const res = await answer(card("worker", patch));
      expect(res.text, JSON.stringify(patch)).toMatch(/stays with the owner/);
    }
    expect(env.answers).toEqual([]);
    // Saying no is always possible.
    const no = await answer(card("worker", cards[0]), { decision: "deny" });
    expect(no.isError, no.text).toBe(false);
  });

  it("needs the release, deploy or merge cover for a card that does it", async () => {
    env.granted("pm", ["approvals"]);
    for (const [command, why] of [
      ["npm publish --access public", /releasing/],
      ["scripts/harden/release.sh --push", /releasing/],
      ["vercel deploy --prod", /deploying/],
      ["gh pr merge 12 --squash", /merging/],
      ["git push origin refs/tags/v1.2.0", /releasing/],
    ] as const) {
      expect((await answer(card("worker", { command }))).text, command).toMatch(why);
    }
    expect(env.answers).toEqual([]);
    env.granted("pm", ["approvals", "release"]);
    const res = await answer(card("worker", { command: "scripts/harden/release.sh --push" }));
    expect(res.isError, res.text).toBe(false);
  });

  it("answers an agent's question, but not a server's form or one for a password", async () => {
    env.granted("pm", ["approvals"]);
    const ask = (question: string, patch: Record<string, unknown> = {}) =>
      env.ask("worker", {
        kind: "user_question",
        questions: [{ id: "q1", question, options: [], multiSelect: false, allowFreeText: true }],
        ...patch,
      });
    const reply = (id: string) =>
      env.call("pm", "answer_approval", { inboxItemId: id, answer: "The blue one" });
    expect((await reply(ask("Which colour?"))).isError).toBe(false);
    expect(env.answers[0]).toMatchObject({ response: { answers: { q1: ["The blue one"] } } });
    expect((await reply(ask("Which colour?", { mcpServer: "forms" }))).isError).toBe(true);
    expect((await reply(ask("What is the password?"))).isError).toBe(true);
    expect(env.answers).toHaveLength(1);
  });
});
