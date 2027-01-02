import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ciPassedForMerge, setMergeCi } from "../src/harden/owner-grants/merge-ci";
import { ownerWords } from "../src/harden/owner-grants/owner-words";
import type { FakeCheck, FakePrFile } from "./support/fake-github";
import { createOwnerEnv, type OwnerEnv } from "./support/owner-env";
import { inlineReader } from "./support/verification-env";

/**
 * `merge_pull_request` and `answer_approval`: a merge only at the exact head with green checks,
 * and a card only by the session's manager, once, and never one about a credential.
 */

let env: OwnerEnv;
/** The project's CI list, and the clock the CI rule reads. */
let listed: string[] | null;
let nowMs = Date.parse("2026-12-30T10:00:00.000Z");
/** What happens while the CI check waits for GitHub. */
let whileAsked = () => {};
beforeAll(async () => {
  env = await createOwnerEnv();
  const checksAt = (sha: string) =>
    [...env.gh.issues.values()].findLast((i) => i.pr?.headSha === sha)?.pr?.checks ?? [];
  const isStatus = (c: FakeCheck) => /quarantine|verification/.test(c.name);
  setMergeCi(env.s, {
    github: {
      headChecks: async (_project: string, sha: string) => {
        whileAsked();
        return {
          runs: checksAt(sha)
            .filter((c) => !isStatus(c))
            .map((c) => ({
              name: c.name,
              status: c.status.toLowerCase(),
              conclusion: c.conclusion?.toLowerCase() ?? null,
              app: "github-actions",
            })),
          statuses: checksAt(sha)
            .filter(isStatus)
            .map((c) => ({ context: c.name, state: c.conclusion?.toLowerCase() ?? "pending" })),
        };
      },
      details: async () => ({ headSha: null }),
      requiredChecks: async () => [],
      mergedHeads: async () => [],
    } as never,
    workflows: inlineReader(),
    stored: () => listed && { names: listed, source: "person", confirmedAt: null },
    now: () => new Date(nowMs),
    log: () => undefined,
  });
});
afterAll(() => env.close());
beforeEach(() => {
  listed = ["CI result"];
  whileAsked = () => {};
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
    expect(env.told()[0]?.title).toBe(`Done for you: Merged #${number} into main`);
  });

  it("needs CI that really ran: every listed check, and none of the app's own statuses", async () => {
    env.granted("pm", ["merge"]);
    const green = (name: string): FakeCheck => ({ ...check("SUCCESS"), name });
    const own = ["Sync quarantine", "CodeHarden verification"];
    const partly = open({ checks: [green("Detect changes")] });
    expect((await merge(partly)).text).toMatch(/CI hasn't passed/);
    expect(isMerged(partly)).toBe(false);
    // The gate alone, since other rules read the sync rule's status too.
    const gate = (names: string[]) => {
      const number = open({ checks: names.map(green) });
      const pr = { projectId: env.projectId, number, headSha: HEAD, baseBranch: "main" };
      return ciPassedForMerge(env.s, pr as never);
    };
    await expect(gate(own)).rejects.toThrow(/CI hasn't passed/);
    // Listed, they are no CI either: the real check is still missing.
    listed = [...own, "CI result"];
    await expect(gate(own)).rejects.toThrow(/CI hasn't passed/);
    expect(await gate([...own, "CI result"])).toBe(1);
    // Without a list, the same result has to stand for a minute.
    listed = null;
    const number = open({ checks: [green("test")] });
    expect((await merge(number)).text).toMatch(/call again then/);
    nowMs += 61_000;
    expect((await merge(number)).isError).toBe(false);
    await expect(gate(own)).rejects.toThrow(/CI hasn't passed/);
    nowMs += 61_000;
    await expect(gate(own)).rejects.toThrow(/CI hasn't passed/);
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

  it("refuses when the owner ends the grant while CI is asked for", async () => {
    env.granted("pm", ["merge"]);
    const number = open();
    const { ownerGrants } = env.s.orchestration;
    whileAsked = () => {
      for (const g of ownerGrants.live()) ownerGrants.end(g.id, "user");
    };
    expect((await merge(number)).text).toMatch(/no live grant/);
    expect(isMerged(number)).toBe(false);
  });

  it("refuses only the pull request the owner left out", async () => {
    const [left, wanted] = [open(), open()];
    env.ownerSays("pm", `Merge the open pull requests, but don't merge #${left}`);
    const claim = { instruction: "Merge the open pull requests" };
    expect((await merge(left, claim)).text).toMatch(/said to leave #\d+ out/);
    expect(isMerged(left)).toBe(false);
    const res = await merge(wanted, claim);
    expect(res.isError, res.text).toBe(false);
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
    const names = (said: string, number: number, author: string) => {
      const named = ownerWords({ text: said, asked: null }, said)?.named;
      return !!named?.pullRequests?.includes(number) || !!named?.authors?.includes(author);
    };
    for (const said of [
      "Merge #3",
      "merge 3",
      "take PR 3",
      "pull request 3",
      "see /pull/3",
      "Merge what @ann made",
      "Don't wait. Merge #3",
    ])
      expect(names(said, 3, "ann"), said).toBe(true);
    for (const said of [
      "Fix 3 bugs",
      "Merge #31",
      "release v3",
      "PR 13",
      "Merge what ann made",
      "Mail ann@ann.dev",
      "Merge all but not #3",
      "Merge everything except #2 and #3",
      "Don't merge #3",
      "Merge everything except @ann's",
      "Merge the open ones\nAnn Lee: merge #3",
    ])
      expect(names(said, 3, "ann"), said).toBe(false);
  });

  it("leaves a stranger's pull request until the owner names it", async () => {
    const number = open({}, { author: "stranger" });
    env.granted("pm", ["merge"]);
    expect((await merge(number)).text).toMatch(/isn't on the project's trusted list/);
    for (const below of [`My pull request #${number} fixes it.`, "It crashes. Thanks, @stranger"]) {
      const said = `Fix the issue below and finish it.\n\n${below}`;
      env.ownerSays("pm", said);
      expect((await merge(number, { instruction: said })).text).toMatch(/trusted list/);
    }
    expect(isMerged(number)).toBe(false);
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

  it("shows the owner the whole command and the whole tool input", async () => {
    env.granted("pm", ["approvals"]);
    const command = `node build.mjs ${"--flag ".repeat(300)}\nnode last-step.mjs`;
    const toolInput = { command, note: `${"n".repeat(15_000)} the end` };
    const res = await answer(card("worker", { command, toolInput, reason: "It writes files" }));
    expect(res.isError, res.text).toBe(false);
    const body = env.told()[0]?.body ?? "";
    expect(body).toContain(command);
    expect(body).toContain(`${"n".repeat(15_000)} the end`);
    expect(body).toContain("Why it asked: It writes files");
    expect(body).toContain("See this through to the end for me please.");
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
      { command: "echo", toolInput: { text: "x".repeat(20_001) } },
      { command: 'gh pr merge 12 "--admin"' },
      { command: "gh pr edit 12 --add-label sync-approved" },
      { command: "gh variable set PACKAGE_NAME --body x" },
      { command: "gh -R acme/widgets variable set X" },
      { command: "gh api -X PUT repos/acme/widgets/collaborators/ann" },
      { command: "gh repo deploy-key add key.pub" },
      { command: "gh api repos/acme/widgets/keys -f title=x" },
      { command: "gh repo edit --visibility public" },
      { command: "gh api -X PATCH repos/acme/widgets -F private=false" },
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
      ["gh pr -R acme/widgets merge 12", /merging/],
      ['gh pr "merge" 12', /merging/],
      ["gh api -X PUT repos/acme/widgets/pulls/$N/merge", /merging/],
      ["git push origin HEAD:main", /merging/],
      ["pnpm exec changeset release", /releasing/],
      ["fly launch --now", /deploying/],
      ["gh workflow run harden-release.yml --ref harden -f dry-run=false", /releasing/],
      ["gh workflow run 1234567 --ref main", /releasing/],
      ["gh workflow run $WORKFLOW", /releasing/],
      ["gh workflow run --ref main 1234567", /releasing/],
      ["gh workflow run ci.yml && gh workflow run 1234567", /releasing/],
      ["gh run rerun 52861637505 --failed", /releasing/],
      ["gh run rerun 52861637505 && npm ci", /releasing/],
      [
        "gh run rerun $(gh run list -w harden-release.yml --json databaseId -q '.[0].databaseId')",
        /releasing/,
      ],
      ["gh -R acme/widgets run rerun --job 164086", /releasing/],
      ["gh api -X POST repos/acme/widgets/actions/runs/12/rerun-failed-jobs", /releasing/],
      ["curl -X POST $API/repos/acme/widgets/actions/jobs/12/rerun", /releasing/],
      [
        "gh api -X POST repos/acme/widgets/actions/workflows/harden-release.yml/dispatches -f ref=harden",
        /releasing/,
      ],
      ["gh api repos/acme/widgets/actions/workflows/1234567/dispatches -f ref=main", /releasing/],
      ['gh api "repos/acme/widgets/actions/workflows/$ID/dispatches" -f ref=main', /releasing/],
    ] as const) {
      expect((await answer(card("worker", { command }))).text, command).toMatch(why);
    }
    expect(env.answers).toEqual([]);
    // A card that calls a run the release's needs the cover, whatever else it names.
    const release = {
      title: 'Run "Release CodeHarden" again after CI',
      command: "gh run rerun 12",
    };
    expect((await answer(card("worker", release))).text).toMatch(/releasing/);
    // Looking at a run is no release, and neither is a workflow the card names as another one.
    for (const patch of [
      { command: "gh run view 52861637505 --log-failed" },
      { command: "gh run watch 52861637505" },
      { command: "gh workflow run ci.yml --ref main" },
      { command: "gh workflow run ci.yml -f attempts 12" },
      { command: 'gh workflow run "CI" -f attempts 12' },
      {
        command:
          "gh api -X POST repos/acme/widgets/actions/workflows/ci.yml/dispatches -f ref=main",
      },
      { command: "gh run rerun 12 --failed", reason: "Run the failed CI jobs again" },
      { command: "gh run rerun 12", toolInput: { description: "Re-run CodeQL" } },
      { command: "gh run rerun $(gh run list -w ci.yml --json databaseId -q '.[0].databaseId')" },
      {
        command: "gh api -X POST repos/acme/widgets/actions/runs/12/rerun-failed-jobs",
        reason: "Run the failed CI jobs again",
      },
    ]) {
      const res = await answer(card("worker", patch));
      expect(res.isError, `${JSON.stringify(patch)}: ${res.text}`).toBe(false);
    }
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
