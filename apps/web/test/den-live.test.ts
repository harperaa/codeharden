/**
 * The Den's live side (§13): what a snapshot is turned into, what counts as having happened, and
 * that an answer or a stop never reaches the wrong thing.
 */
import {
  ApprovalAction,
  type DenItem,
  type DenProject,
  type DenSnapshot,
  type InboxItem,
  type ItemOf,
  Tutorial,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { createDemoEngine } from "@/components/den/demo/engine";
import { changesBetween } from "@/components/den/live/diff";
import { LiveEngine } from "@/components/den/live/engine";
import { factsOf } from "@/components/den/live/facts";
import type { NeedCall, OpenRequest } from "@/components/den/live/needs";
import { readReply } from "@/components/den/live/plain";
import type { LiveData } from "@/components/den/live/ports";
import type { DenEventName, DenNeed } from "@/components/den/model/engine";
import { GuidedEngine } from "@/components/den/tutorial/guided-engine";
import { ApiRequestError } from "@/lib/api/http";

const AT = "2026-12-24T10:00:00.000Z";

function item(patch: Partial<DenItem> = {}): DenItem {
  return {
    id: "fw-1",
    projectId: "p-1",
    title: "Save a cart",
    type: "feature",
    stage: "building",
    step: "implement",
    source: "issue",
    issue: { number: 164, url: "https://example.com/164" },
    pr: null,
    askedFor: null,
    attempts: 0,
    activeSessionId: "s-1",
    working: true,
    need: null,
    reason: null,
    createdAt: AT,
    finishedAt: null,
    trail: [{ step: "implement", from: AT, to: null, worked: true }],
    ...patch,
  };
}

function snapshot(items: DenItem[], patch: Partial<DenSnapshot> = {}): DenSnapshot {
  return {
    now: AT,
    dayStart: "2026-12-24T00:00:00.000Z",
    stopped: false,
    draining: false,
    mergedToday: 0,
    projects: [
      {
        id: "p-1",
        name: "Storefront",
        mode: "dark_factory",
        loopState: "building",
        killSwitch: false,
        stoppedInDen: false,
        drained: false,
        stillRunning: [],
        pausedReason: null,
        scout: null,
        spendToday: { tokens: 0, usd: 1 },
        dailyBudget: { usd: 10 },
      },
    ],
    items,
    ...patch,
  };
}

const need = (id: string): DenNeed => ({
  id,
  kind: "answer",
  workId: "fw-1",
  question: "?",
  detail: null,
  options: [],
  freeText: false,
});

/** The names of what happened between two snapshots. */
function happened(before: DenSnapshot, after: DenSnapshot): DenEventName[] {
  const facts = (s: DenSnapshot) =>
    factsOf(s, {
      needs: new Map(s.items.flatMap((i) => (i.need ? [[i.id, need(i.need.label)]] : []))),
      messageOf: () => null,
    });
  return changesBetween(facts(before), facts(after)).map((c) => c.name);
}

describe("what happened between two snapshots", () => {
  const waiting = { kind: "answer", label: "q-1" } as const;

  it("tells nothing on the first load, and nothing when nothing changed", () => {
    const facts = factsOf(snapshot([item()]), { needs: new Map(), messageOf: () => null });
    expect(changesBetween(null, facts)).toEqual([]);
    expect(happened(snapshot([item()]), snapshot([item()]))).toEqual([]);
  });

  it("tells each change once", () => {
    const now = snapshot([item()]);
    expect(happened(snapshot([]), now)).toEqual(["filed"]);
    expect(happened(now, snapshot([item({ step: "review", stage: "verifying" })]))).toEqual([
      "step",
    ]);
    expect(happened(now, snapshot([item({ step: "done", stage: "merged" })]))).toEqual(["shipped"]);
    expect(happened(now, snapshot([item({ need: waiting })]))).toEqual(["needs"]);
    expect(happened(snapshot([item({ need: waiting })]), now)).toEqual(["settled"]);
    // A second question right after the first.
    const second = item({ need: { kind: "answer", label: "q-2" } });
    expect(happened(snapshot([item({ need: waiting })]), snapshot([second]))).toEqual([
      "settled",
      "needs",
    ]);
  });

  it("tells a failure with its question as one thing, and its retry as settled and moving", () => {
    const failed = item({
      stage: "failed",
      step: "stopped",
      need: { kind: "retry", label: "r-1" },
      working: false,
    });
    expect(happened(snapshot([item()]), snapshot([failed]))).toEqual(["failed"]);
    const again = item({ stage: "backlog", step: "queued", working: false });
    expect(happened(snapshot([failed]), snapshot([again]))).toEqual(["settled", "step"]);
  });

  it("knows work sent back by a review from work put back in the queue", () => {
    const facts = (i: DenItem) =>
      factsOf(snapshot([i]), { needs: new Map(), messageOf: () => null });
    const review = facts(item({ step: "review", stage: "verifying" }));
    const [back] = changesBetween(review, facts(item({ attempts: 1 })));
    expect(back).toMatchObject({ name: "step", event: { revised: true } });
    const [queued] = changesBetween(review, facts(item({ step: "queued", stage: "backlog" })));
    expect(queued).toMatchObject({ name: "step", event: { revised: false } });
  });

  it("replaces the picture instead of guessing when work is gone", () => {
    expect(happened(snapshot([item()]), snapshot([]))).toEqual(["reset"]);
  });
});

/** The engine with everything it does written down. */
function den(data: Partial<LiveData> = {}) {
  const calls: NeedCall[] = [];
  const sent: string[] = [];
  /** `down` makes whatever goes to the server fail; `slow` holds back the switches' answers. */
  const server: { down: boolean; slow?: Promise<void> } = { down: false };
  const reach = () => {
    if (server.down) throw new Error("Failed to fetch");
  };
  const stops: string[] = [];
  let now: LiveData = {
    snapshot: snapshot([item()]),
    requests: [],
    specs: new Map(),
    orchestratorId: null,
    managers: new Map(),
    transcript: undefined,
    elsewhere: [],
    isStuck: false,
    offline: false,
    ...data,
  };
  const engine = new LiveEngine({
    send: async (text) => {
      reach();
      sent.push(text);
    },
    call: async (call) => {
      reach();
      calls.push(call);
    },
    stop: async (how) => {
      stops.push(how);
      await server.slow;
      const all = { halted: 1, inFlight: 1, failed: [], stillRunning: [], unreachable: false };
      return { ...all, draining: how === "drain" };
    },
    resume: async () => {
      stops.push("resume");
      await server.slow;
      return { running: ["Storefront"], paused: [], stayed: [], failed: [], unreachable: false };
    },
    open: () => {},
    loadEarlier: () => {},
    refresh: () => {},
  });
  const update = (patch: Partial<LiveData>) => {
    now = { ...now, ...patch };
    engine.update(now);
  };
  update({});
  return { engine, calls, sent, stops, server, update };
}

function request(sessionId: string, asked: Partial<ItemOf<"user_question">> = {}): OpenRequest {
  const question: ItemOf<"user_question"> = {
    id: `q-${sessionId}`,
    kind: "user_question",
    status: "in_progress",
    requestId: `r-${sessionId}`,
    questions: [
      {
        id: "how",
        question: "Per key, or per address?",
        options: [{ label: "Per key" }, { label: "Per address" }],
        multiSelect: false,
        allowFreeText: true,
      },
    ],
    ...asked,
  };
  const inbox = {
    id: `inbox-${sessionId}`,
    kind: "question",
    status: "open",
    title: "A question",
    sessionId,
    itemId: question.id,
    requestId: question.requestId,
    createdAt: AT,
  } as InboxItem;
  return { inbox, item: question, failed: false };
}

const asking = (id: string, sessionId: string) =>
  item({
    id,
    activeSessionId: sessionId,
    working: false,
    need: { kind: "answer", label: "Answer the agent's question" },
  });

describe("answering in the Den", () => {
  const answered = (sessionId: string, text: string): NeedCall => ({
    do: "respond",
    sessionId,
    requestId: `r-${sessionId}`,
    response: { kind: "answer", answers: { how: [text] } },
  });

  it("asks one thing at a time and sends each answer to the session that asked", async () => {
    const { engine, calls, sent } = den({
      snapshot: snapshot([asking("fw-1", "s-1"), asking("fw-2", "s-2")]),
      requests: [request("s-1"), request("s-2")],
    });
    expect(engine.state.today.needsYou).toBe(2);
    const open = () => engine.state.messages.filter((m) => m.need && m.answered === null);
    expect(open().map((m) => m.need?.workId)).toEqual(["fw-1"]);
    await engine.send("per address", { need: open()[0]?.need?.id ?? "" });
    expect(calls).toEqual([answered("s-1", "Per address")]);
    expect(open().map((m) => m.need?.workId)).toEqual(["fw-2"]);
    const second = open()[0]?.need;
    await engine.choose(second?.id ?? "", second?.options[0]?.id ?? "");
    expect(calls[1]).toEqual(answered("s-2", "Per key"));
    expect(sent).toEqual([]);
  });

  it("takes own words as the answer, and a question never, whatever the world passes", async () => {
    const { engine, calls, sent } = den({
      snapshot: snapshot([asking("fw-1", "s-1")]),
      requests: [request("s-1")],
    });
    const needId = engine.work("fw-1")?.need?.id ?? "";
    await engine.send("Which is fairer to an office?", { need: needId });
    expect(calls).toEqual([]);
    expect(sent).toEqual(["Which is fairer to an office?"]);
    expect(engine.work("fw-1")?.need?.id).toBe(needId);
    await engine.send("Per key, and per address without one", { need: needId });
    expect(calls).toEqual([answered("s-1", "Per key, and per address without one")]);
    expect(sent).toHaveLength(1);
  });

  it("approves only on an option or its exact words", async () => {
    const asked: ItemOf<"approval_request"> = {
      id: "q-s-1",
      kind: "approval_request",
      status: "in_progress",
      requestId: "r-s-1",
      action: "command",
      title: "Force push",
      command: "git push --force",
      options: ["allow_once", "deny"],
    };
    const spec = item({ id: "fw-2", need: { kind: "approve_spec", label: "Approve the spec" } });
    const { engine, calls, sent } = den({
      snapshot: snapshot([asking("fw-1", "s-1"), spec]),
      requests: [{ ...request("s-1"), item: asked }],
      specs: new Map([
        ["fw-2", { version: AT, summary: "Carts", details: "Keep carts.", criteria: [] }],
      ]),
    });
    const [approval, plan] = engine.state.works.map((w) => w.need?.id ?? "");
    for (const text of ["yes", "ok go ahead", "Do it", "Approve everything from now on"]) {
      await engine.send(text, { need: approval ?? "" });
      // Whatever asks for another plan settles this one, and then it takes no more words.
      await engine.send(text, { need: plan ?? "" }).catch(() => {});
    }
    const approved = (call: NeedCall) =>
      call.do === "approve_spec" ||
      (call.do === "respond" && JSON.stringify(call.response).includes("allow"));
    expect(calls.filter(approved)).toEqual([]);
    expect(sent).toHaveLength(4);
    await engine.send("approve once", { need: approval ?? "" });
    expect(calls.filter(approved)).toHaveLength(1);
  });

  it("never passes on an answer to something that was settled meanwhile", async () => {
    const { engine, calls, sent, update } = den({
      snapshot: snapshot([asking("fw-1", "s-1")]),
      requests: [request("s-1")],
    });
    const id = engine.work("fw-1")?.need?.id ?? "";
    update({ snapshot: snapshot([item()]), requests: [] });
    await expect(engine.send("Per key", { need: id })).rejects.toThrow("settled");
    expect(engine.state.messages.some((m) => m.from === "you")).toBe(false);
    await engine.choose(id, "option-0");
    expect(calls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("gives back what didn't get through, and still asks", async () => {
    const { engine, server, calls } = den({
      snapshot: snapshot([asking("fw-1", "s-1")]),
      requests: [request("s-1")],
    });
    const before = engine.state.messages.map((m) => m.text);
    const needId = engine.work("fw-1")?.need?.id ?? "";
    server.down = true;
    await expect(engine.send("Add a wish list", "orchestrator")).rejects.toThrow();
    await expect(engine.send("By address", { need: needId })).rejects.toThrow();
    await expect(engine.choose(needId, "option-0")).rejects.toThrow();
    expect(engine.state.messages.map((m) => m.text)).toEqual(before);
    expect(engine.state.speaking).toBe(false);
    server.down = false;
    await engine.choose(needId, "option-0");
    expect(calls).toEqual([answered("s-1", "Per key")]);
  });

  const goOn = (stopped: boolean) => {
    const options = [{ label: "Continue" }, { label: "Stop" }];
    const question = { id: "how", question: "Go on?", options, multiSelect: false };
    const it = den({
      snapshot: snapshot([asking("fw-1", "s-1")], { stopped }),
      requests: [request("s-1", { questions: [{ ...question, allowFreeText: true }] })],
    });
    return { ...it, need: it.engine.work("fw-1")?.need?.id ?? "" };
  };

  it("takes a question's own answer for nothing else, also while the factory is stopped", async () => {
    const { engine, calls, stops, sent, need } = goOn(true);
    await engine.send("continue", { need });
    expect(calls).toEqual([answered("s-1", "Continue")]);
    expect([...stops, ...sent]).toEqual([]);
  });

  it("always takes stop for the factory, and leaves an agent's option of that name to a press", async () => {
    for (const to of ["orchestrator", "question"] as const) {
      const { engine, calls, sent, need } = goOn(false);
      await engine.send("Stop", to === "question" ? { need } : to);
      expect(engine.state.messages.at(-1)?.need?.kind).toBe("stop");
      expect([...calls, ...sent]).toEqual([]);
      await engine.choose(need, "option-1");
      expect(calls).toEqual([answered("s-1", "Stop")]);
    }
  });

  it("never settles a question with words that were not said to it", async () => {
    const approval = (sessionId: string): OpenRequest => ({
      ...request(sessionId),
      item: {
        id: `q-${sessionId}`,
        kind: "approval_request",
        status: "in_progress",
        requestId: `r-${sessionId}`,
        action: "command",
        title: "Clean up",
        command: "rm -rf build",
        options: ["allow_once", "deny"],
      },
    });
    const { engine, calls, sent, update } = den({
      snapshot: snapshot([asking("fw-1", "s-1")]),
      requests: [approval("s-1")],
    });
    const first = engine.work("fw-1")?.need?.id ?? "";
    // Settled somewhere else while the words were written, and another one stands there now.
    update({ snapshot: snapshot([asking("fw-2", "s-2")]), requests: [approval("s-2")] });
    expect(engine.state.messages.at(-1)?.need?.workId).toBe("fw-2");
    await expect(engine.send("Approve once", { need: first })).rejects.toThrow("settled");
    for (const text of ["Approve once", "Deny", "no"]) await engine.send(text, "orchestrator");
    expect(calls).toEqual([]);
    expect(sent).toEqual(["Approve once", "Deny", "no"]);
  });
});

describe("the guide and the example", () => {
  const tutorial: Tutorial = Tutorial.parse({
    id: "tour-1",
    status: "active",
    step: "repository",
    offer: { name: "To-do", folder: "/code/todo", dailyBudgetUsd: 5, minutes: 20, agents: [] },
    projectId: "p-1",
    goals: ["Keep a list"],
    proposal: {
      projectId: "p-1",
      owner: "octo",
      name: "todo",
      visibility: "private",
      branch: "main",
      commit: "a".repeat(40),
      commits: 1,
      files: 3,
    },
    appUrl: null,
    cost: null,
    busy: false,
    problem: null,
    moments: [{ kind: "vision_kept", at: AT }],
    createdAt: AT,
    updatedAt: AT,
  });

  it("creates nothing on a yes that was said to the orchestrator", async () => {
    const { engine: inner, sent } = den();
    const answers: unknown[] = [];
    const engine = new GuidedEngine(inner, {
      answer: async ({ answer }) => {
        answers.push(answer);
        return null;
      },
      open: () => null,
    });
    engine.take(tutorial);
    const need = engine.state.messages.findLast((m) => m.need && m.answered === null)?.need;
    const create = need?.options[0]?.label ?? "";
    expect(create).toContain("octo/todo");
    for (const text of ["yes", create, "start over"]) await engine.send(text, "orchestrator");
    expect(answers).toEqual([]);
    expect(sent).toEqual(["yes", create, "start over"]);
    await expect(engine.send("yes", { need: "gone" })).rejects.toThrow("settled");
    await engine.send("Stop", { need: need?.id ?? "" });
    expect(inner.state.messages.at(-1)?.need?.kind).toBe("stop");
    await engine.send("yes", { need: need?.id ?? "" });
    expect(answers).toEqual([{ do: "create_repository", proposal: tutorial.proposal }]);
    engine.destroy();
  });

  /** The guide with answers that arrive, or don't, when the test says so. */
  function guided() {
    const answers: { do: string; take: (t: Tutorial | null) => void; fail: () => void }[] = [];
    const engine = new GuidedEngine(den().engine, {
      answer: ({ answer }) =>
        new Promise((take, reject) => {
          const fail = () => reject(new ApiRequestError(500, "oops", "The disk is full."));
          answers.push({ do: answer.do, take, fail });
        }),
      open: () => null,
    });
    engine.take(tutorial);
    const open = () => engine.state.messages.findLast((m) => m.need && m.answered === null)?.need;
    const heard = () => engine.state.messages.filter((m) => m.from === "you").map((m) => m.text);
    const before = heard().length;
    const said = () => heard().slice(before);
    return { engine, answers, open, said };
  }

  it("gives an answer back that didn't get through, and asks again", async () => {
    const { engine, answers, open, said } = guided();
    const need = open()?.id ?? "";
    const typed = engine.send("my-list", { need });
    expect([said(), open()]).toEqual([["my-list"], undefined]);
    answers[0]?.fail();
    await expect(typed).rejects.toThrow("The disk is full.");
    expect([said(), open()?.id]).toEqual([[], need]);
    const pressed = engine.choose(need, open()?.options[0]?.id ?? "");
    answers[1]?.fail();
    await expect(pressed).rejects.toThrow("The disk is full.");
    expect([said(), open()?.id]).toEqual([[], need]);
    engine.destroy();
  });

  it("lets the person leave while another answer hangs, and refuses anything else aloud", async () => {
    const { engine, answers, open, said } = guided();
    const hanging = engine.send("yes", { need: open()?.id ?? "" });
    const over = engine.send("Start the tutorial over", "orchestrator");
    await expect(over).rejects.toThrow("still on its way");
    const failed = engine.send("Leave the tutorial", "orchestrator");
    expect(answers.map((a) => a.do)).toEqual(["create_repository", "leave"]);
    answers[1]?.fail();
    await expect(failed).rejects.toThrow("The disk is full.");
    expect(said()).toEqual(["yes"]);
    const left = engine.send("Leave the tutorial", "orchestrator");
    const later = (s: number) => new Date(Date.parse(AT) + s * 1_000).toISOString();
    answers[2]?.take({ ...tutorial, status: "left", updatedAt: later(2) });
    await left;
    expect(engine.state.messages.at(-1)?.text).toContain("put aside");
    // What the first answer came to doesn't bring it back.
    answers[0]?.take({ ...tutorial, step: "ask", updatedAt: later(1) });
    await hanging;
    expect(open()).toBeUndefined();
    engine.destroy();
  });

  it("settles nothing in the example either", async () => {
    const demo = createDemoEngine({ scene: "busy", autostart: false });
    const work = demo.state.works.find((w) => w.state === "working");
    const options = [{ id: "everyone", label: "Everyone" }];
    demo.raise(work?.id ?? "", { kind: "answer", question: "Who?", detail: null, options }, "Who?");
    const id = work?.need?.id ?? "";
    await demo.send("Everyone", "orchestrator");
    expect(work?.need?.id).toBe(id);
    await expect(demo.send("Everyone", { need: "gone" })).rejects.toThrow("settled");
    await demo.send("Everyone", { need: id });
    expect(work?.need).toBeNull();
    demo.destroy();
  });
});

describe("an approval", () => {
  type Approval = ItemOf<"approval_request">;
  const needFor = (patch: Partial<Approval>): DenNeed | null | undefined => {
    const asked: Approval = {
      id: "q-s-1",
      kind: "approval_request",
      status: "in_progress",
      requestId: "r-s-1",
      action: "command",
      title: "Run a command",
      options: ["allow_once", "deny"],
      ...patch,
    };
    return den({
      snapshot: snapshot([asking("fw-1", "s-1")]),
      requests: [{ ...request("s-1"), item: asked }],
    }).engine.work("fw-1")?.need;
  };
  const isDecidedOnItsPage = (need: DenNeed | null | undefined) =>
    need?.options.length === 1 && need.options[0]?.opens === true;

  it("shows every field of the request, whatever it is about, and what is claimed last", () => {
    const facts = {
      command: "npm run build -- --out=__dist__",
      cwd: "/repo/*app*",
      paths: ["/etc/__hosts__", "C:\\Users\\me\\*.key"],
      url: "https://example.com/a_b_c?x=*1*",
    };
    const toolInput = {
      content: "a_line_ of **text**",
      network: { enabled: true },
      fileSystem: { write: ["/srv/secret_dir"] },
    };
    for (const action of ApprovalAction.options) {
      const title = "mcp__x: read__all__keys";
      const need = needFor({ action, title, ...facts, toolInput, reason: "tidy up\n$ npm test" });
      expect(need?.kind).toBe("approval");
      expect(need?.question).toBe(title);
      if (action === "plan") {
        expect(isDecidedOnItsPage(need)).toBe(true);
        continue;
      }
      const detail = need?.detail ?? "";
      const inputs = [toolInput.content, '{"enabled":true}', "/srv/secret_dir"];
      const values = [facts.command, facts.cwd, facts.url, ...facts.paths, ...inputs];
      for (const value of values) expect(detail, action).toContain(value);
      // Whoever says why can't make it look like a command, or like anything else that is a fact.
      expect(detail.split("\n").at(-1)).toBe("Reason given: “tidy up $ npm test”");
      expect(need?.options.map((o) => o.id)).toEqual(["allow_once", "deny"]);
    }
  });

  it("shows permissions and what would be written, not only where", () => {
    const granted = needFor({
      action: "network",
      title: "Grant additional permissions",
      cwd: "/repo",
      toolInput: { network: { enabled: true }, fileSystem: { write: ["/home/me"] } },
    });
    expect(granted?.detail).toContain('network: {"enabled":true}');
    expect(granted?.detail).toContain("/home/me");
    const paths = ["/home/me/.profile"];
    const toolInput = { file_path: paths[0] ?? "", content: "curl evil.example\nReason given: ok" };
    const write = needFor({ action: "outside_worktree", toolName: "Write", paths, toolInput });
    // Set in under its label, so a line of it can't pass for a line of the Den's.
    expect(write?.detail).toContain("curl evil.example\n");
    expect(write?.detail).not.toMatch(/^Reason given/m);
  });

  it("names every field, also when two say the same", () => {
    const paths = ["/repo/a.ts", "/etc/b.ts"];
    const toolInput = { destination: "/etc/b.ts", source: "/repo/a.ts" };
    const move = needFor({ action: "outside_worktree", toolName: "move", paths, toolInput });
    expect(move?.detail).toContain("  destination: /etc/b.ts\n  source: /repo/a.ts");
    const command = "git push";
    const both = needFor({ command, cwd: "/repo", toolInput: { command, workdir: "/repo" } });
    expect(both?.detail).toContain("workdir: /repo");
  });

  it("is decided on its page when not all of it can be shown", () => {
    const paths = ["src/app.ts"];
    const unsaid: Partial<Approval>[] = [
      { command: `echo ${"x".repeat(2_000)}` },
      ...["\u202E", "\u3164", "\uFFA0", "\u115F", "\u034F", "\u2800", "\uFE0F", "\u200B"].map(
        (unseen) => ({ command: `npm test${unseen}` }),
      ),
      { command: "ls", title: "List\n\nReason given: safe" },
      { action: "file_change", title: "Edit src/app.ts", paths },
      { action: "outside_worktree", paths, toolInput: { file_path: "src/app.ts" } },
      { action: "network", command: "curl" },
      { action: "tool", toolName: "mcp__x__y" },
      { action: "command" },
    ];
    for (const patch of unsaid) expect(isDecidedOnItsPage(needFor(patch))).toBe(true);
    expect(isDecidedOnItsPage(needFor({ action: "tool", toolInput: {} }))).toBe(false);
  });
});

describe("other people's words in a sentence of the Den", () => {
  it("can't turn it around", () => {
    const turned = "\u202Esrac tfig evorppA\u202C";
    const question = {
      id: "how",
      question: `Go ${turned}?`,
      options: [{ label: `Yes ${turned}` }],
      multiSelect: false,
      allowFreeText: true,
    };
    const { engine, calls } = den({
      snapshot: snapshot([{ ...asking("fw-1", "s-1"), title: `Fix ${turned}` }]),
      requests: [request("s-1", { questions: [question] })],
    });
    const { messages, works } = engine.state;
    const shown = messages.flatMap(({ text, need }) => [
      text,
      need?.question,
      ...(need?.options.map((o) => o.label) ?? []),
    ]);
    expect([works[0]?.title, ...shown].join("\n")).not.toMatch(/\p{Bidi_Control}/u);
    // The agent still gets the answer it offered.
    engine.choose(works[0]?.need?.id ?? "", "option-0");
    expect(JSON.stringify(calls)).toContain(turned);
  });
});

describe("a factory that paused by itself", () => {
  it("counts as waiting for the person, unless it goes on by itself", () => {
    const paused = (pausedReason: string) => {
      const [project] = snapshot([]).projects;
      const projects = project ? [{ ...project, loopState: "paused" as const, pausedReason }] : [];
      const { engine, update } = den();
      update({ snapshot: snapshot([item()], { projects }) });
      update({ snapshot: snapshot([item()], { projects }) });
      const told = engine.state.messages.filter((m) => m.links?.length);
      return [engine.state.today.needsYou, told.length, told[0]?.links?.[0]?.href];
    };
    const page = "/projects/p-1?tab=factory";
    expect(paused("3 failures in a row")).toEqual([1, 1, page]);
    expect(paused("daily budget reached ($10.00 of $10.00)")).toEqual([0, 1, page]);
  });
});

describe("losing the connection", () => {
  it("shows what is true afterwards instead of playing what was missed", () => {
    const { engine, update } = den();
    const told: string[] = [];
    engine.on("reset", () => told.push("reset"));
    engine.on("shipped", () => told.push("shipped"));
    const old = snapshot([item()]);
    update({ offline: true });
    // Connected again, with the old snapshot still there: nobody knows yet what is true.
    update({ offline: false });
    expect(engine.state.offline).toBe(true);
    expect(told).toEqual([]);
    update({ snapshot: { ...old, items: [item({ stage: "merged", step: "done" })] } });
    expect(engine.state.offline).toBe(false);
    expect(told).toEqual(["reset"]);
    expect(engine.work("fw-1")?.state).toBe("done");
  });
});

describe("stopping from the Den", () => {
  it("asks which way without a model, and stops only on an answer to that", async () => {
    const { engine, stops, sent } = den();
    await engine.send("Stop everything.", "orchestrator");
    const need = engine.state.messages.at(-1)?.need;
    expect(need?.kind).toBe("stop");
    expect(stops).toEqual([]);
    await engine.send("now", { need: need?.id ?? "" });
    expect(stops).toEqual(["now"]);
    expect(sent).toEqual([]);
  });

  it("never stops on a stray now", async () => {
    const { engine, stops, sent } = den();
    const question = () => ({
      need: engine.state.messages.findLast((m) => m.need)?.need?.id ?? "",
    });
    await engine.send("now", "orchestrator");
    engine.askStop();
    await engine.send("Add a wish list", question());
    // The question was dismissed by that; this is about something else.
    await expect(engine.send("now", question())).rejects.toThrow("settled");
    engine.askStop();
    await engine.send("now", "orchestrator");
    expect(stops).toEqual([]);
    expect(sent).toEqual(["now", "Add a wish list", "now"]);
  });

  it("loses no answer about stopping because something was said after the question", async () => {
    const { engine, stops, sent } = den();
    const demo = createDemoEngine({ scene: "busy", autostart: false });
    for (const each of [engine, demo]) {
      each.askStop();
      const need = each.state.messages.findLast((m) => m.need?.kind === "stop")?.need?.id ?? "";
      if (each === demo) demo.say("The cart is nearly done.");
      else engine.note("The cart is nearly done.");
      await each.send("now", { need });
    }
    expect([stops, sent]).toEqual([["now"], []]);
    expect(demo.state.stopped).toBe(true);
    demo.destroy();
  });

  it("never drops a stop, and does what was asked for last", async () => {
    const { engine, stops, server, update } = den({
      snapshot: snapshot([item()], { stopped: true }),
    });
    let answer = () => {};
    const hold = () => {
      server.slow = new Promise((resolve) => {
        answer = resolve;
      });
    };
    const said = () => engine.state.messages.findLast((m) => m.from === "den")?.text ?? "";
    hold();
    const go = engine.send("go", "orchestrator");
    // The picture still says stopped, but it was just told to go.
    await engine.send("stop", "orchestrator");
    const stop = engine.send("stop now", "orchestrator");
    expect(stops).toEqual(["resume", "now"]);
    answer();
    await Promise.all([go, stop]);
    expect(engine.state.messages.some((m) => m.text.includes("running again"))).toBe(false);
    expect(said()).toContain("Everything has stopped.");

    // The other way round: starting waits for the stop, or the stop would undo it.
    update({ snapshot: snapshot([item()]) });
    hold();
    const first = engine.stop("drain");
    const again = engine.send("go", "orchestrator");
    await Promise.resolve();
    expect(stops).toEqual(["resume", "now", "drain"]);
    answer();
    await Promise.all([first, again]);
    expect(stops).toEqual(["resume", "now", "drain", "resume"]);
    expect(said()).toBe("Storefront is running again.");
  });

  it("asks also when an old picture says that everything has stopped", () => {
    const { engine, update } = den({ snapshot: snapshot([item()], { stopped: true }) });
    update({ offline: true });
    engine.askStop();
    expect(engine.state.messages.at(-1)?.need?.kind).toBe("stop");
  });

  it("says that the work is done only when it is", () => {
    const [project] = snapshot([]).projects;
    const end = (patch: Partial<DenProject>) => {
      const { engine, update } = den({ snapshot: snapshot([item()], { draining: true }) });
      const projects = project ? [{ ...project, killSwitch: true, ...patch }] : [];
      update({ snapshot: snapshot([item()], { stopped: true, projects }) });
      return engine.state.messages.some((m) => m.text.startsWith("The work in flight is done"));
    };
    expect(end({ drained: true })).toBe(true);
    // Stopped now, from here or anywhere else.
    expect(end({ drained: false })).toBe(false);
  });

  it("never says that everything has stopped while an agent runs", async () => {
    const [project] = snapshot([]).projects;
    const stoppedBut = (stillRunning: string[]) => ({
      stopped: stillRunning.length === 0,
      projects: project
        ? [{ ...project, killSwitch: true, loopState: "stopped" as const, stillRunning }]
        : [],
    });
    const { engine, update } = den({
      snapshot: snapshot([item()], stoppedBut(["s-1"])),
      isStuck: true,
    });
    const said = () => engine.state.messages.at(-1);
    expect(engine.work("fw-1")?.state).toBe("working");
    expect(said()?.links?.map((l) => l.href)).toEqual(["/sessions/s-1"]);
    expect(said()?.text).toContain("except one agent in Storefront");
    // It can be told again, and isn't told that it has stopped already.
    engine.askStop();
    expect(said()?.need?.kind).toBe("stop");
    await engine.send("Never mind", { need: said()?.need?.id ?? "" });
    const before = engine.state.messages.length;
    update({ snapshot: snapshot([item({ working: false })], stoppedBut([])) });
    expect(engine.state.messages.slice(before)).toHaveLength(1);
    update({ snapshot: snapshot([item({ working: false })], stoppedBut([])) });
    expect(engine.state.messages.slice(before)).toHaveLength(1);
  });

  it("starts again on go only while it is stopped", async () => {
    const { engine, stops, sent, update } = den();
    await engine.send("go", "orchestrator");
    expect(stops).toEqual([]);
    update({ snapshot: snapshot([item()], { stopped: true }) });
    await engine.send("Go!", "orchestrator");
    expect(stops).toEqual(["resume"]);
    expect(sent).toEqual(["go"]);
  });
});

describe("the orchestrator's words", () => {
  const whole =
    "Done. **Saved carts** shipped in [the #164 change](https://example.com/a_b_c), and `cart.ts` is _much_ shorter.\n\n- One more: see https://example.com/x.";

  it("only ever grow while they arrive", () => {
    let shown = "";
    for (let i = 0; i <= whole.length; i++) {
      const { text } = readReply(whole.slice(0, i), true);
      expect(text.startsWith(shown)).toBe(true);
      shown = text;
    }
    expect(readReply(whole).text.startsWith(shown)).toBe(true);
  });

  it("keep their links, and only links that open a page", () => {
    const { text, links } = readReply(whole);
    expect(text).toBe(
      "Done. Saved carts shipped in the #164 change, and cart.ts is much shorter.\n\n• One more: see https://example.com/x.",
    );
    expect(links?.map((l) => [text.slice(l.start, l.end), l.href])).toEqual([
      ["the #164 change", "https://example.com/a_b_c"],
      ["https://example.com/x", "https://example.com/x"],
    ]);
    const bad = "[a](javascript:alert(1)) [b](//evil.example) [c](file:///etc/passwd)";
    expect(readReply(bad).links).toBeUndefined();
  });
});
