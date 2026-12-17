import {
  agentEventToNewEvent,
  defaultCloudBackendSettings,
  RespondRequest,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { carriedContinueMessage } from "../src/harden/sandboxes/lifecycle-messages";
import {
  INBOX_STOPPED_APPROVAL,
  INBOX_STOPPED_QUESTION,
} from "../src/harden/sandboxes/lifecycle-requests";
import { RESTART_CONTINUE_MESSAGE } from "../src/services/sessions/recovery";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { waitUntil } from "./support/harness";

/**
 * The owner's rule of 2026-11-28: "any sandbox that is waiting for anything more than a few mins
 * should stop and save cost and resume when needed". Both stops default to 5 minutes; a running
 * turn is never stopped for them; a question answered meanwhile goes to the agent with the
 * resume, an approval is asked again. Scripted backend, test clock.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
  // The page's defaults, untouched.
  await env.settings({});
});
afterEach(() => env.close());

const userTexts = (id: string) =>
  env.items(id, ["user_message"]).map((i) => (i.kind === "user_message" ? i.input.text : ""));
const inbox = (id: string) => env.server.services.inbox.list({ sessionId: id });

/** A question in the session's latest turn, as a provider (or CodeDen's `ask_user`) asks it. */
function ask(id: string, requestId: string, deferred: boolean) {
  const { sessionRepo } = env.server.services;
  const session = sessionRepo.get(id);
  const turnId = sessionRepo.rootTurnIds(session).at(-1);
  if (!session.rootThreadId || !turnId) throw new Error("no turn");
  env.server.store.append([
    agentEventToNewEvent(id, {
      type: "item.started",
      threadId: session.rootThreadId,
      turnId,
      item: {
        id: `item-${requestId}`,
        kind: "user_question",
        status: "in_progress",
        requestId,
        ...(deferred ? { deferred: true } : {}),
        questions: [
          {
            id: "q1",
            question: "Which colour?",
            options: [],
            multiSelect: false,
            allowFreeText: true,
          },
        ],
      },
    }),
  ]);
}

const answerOf = (requestId: string, colour: string) =>
  RespondRequest.parse({ requestId, response: { kind: "answer", answers: { q1: [colour] } } });

/** Tick, then move the clock and tick again: the lifecycle's view after `minutes`. */
async function after(minutes: number) {
  await env.lifecycle.tick();
  env.advance(minutes * MIN);
  await env.lifecycle.tick();
}

describe("the 5-minute defaults", () => {
  it("both stops start at 5 minutes", () => {
    const settings = defaultCloudBackendSettings(true);
    expect(settings.idleStopMinutes).toBe(5);
    expect(settings.waitingStopMinutes).toBe(5);
  });

  it("an idle sandbox runs 4 minutes and stops at 5, to save cost", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    await after(4);
    expect(box.state).toBe("running");
    env.advance(MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toEqual(["idle_stop"]);
    const [note] = env.items(id, ["notice"]).filter((i) => i.kind === "notice" && i.code);
    expect(note?.kind === "notice" && note.message).toMatch(/to save cost after 5 minutes/);
  });

  it("a running turn is never stopped for them", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    const repo = env.server.services.sessionRepo;
    repo.update(id, (s) => ({ ...s, status: "running" }));
    await after(30);
    await after(30);
    expect(box.state).toBe("running");
    expect(env.notes(id)).toEqual([]);
    // Once the turn is over, the idle stop counts from its end.
    repo.update(id, (s) => ({ ...s, status: "idle" }));
    await after(5);
    expect(box.state).toBe("stopped");
  });
});

describe("waiting on you", () => {
  it("an approval: stopped at 5 minutes, the inbox says so, and answering asks again instead of applying it", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");
    await after(4);
    expect(box.state).toBe("running");
    env.advance(MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toEqual(["waiting_stop"]);
    const [item] = inbox(id).filter((i) => i.kind === "approval");
    expect(item?.body).toContain(INBOX_STOPPED_APPROVAL);
    expect(env.status(id)).toBe("waiting");

    const [approval] = env.items(id, ["approval_request"]);
    if (approval?.kind !== "approval_request") throw new Error("no approval");
    await env.server.services.sessions.respond(
      id,
      RespondRequest.parse({
        requestId: approval.requestId,
        response: { kind: "approval", decision: "allow_once" },
      }),
    );
    expect(box.state).toBe("running");
    await waitUntil(() => userTexts(id).includes(RESTART_CONTINUE_MESSAGE));
    await waitUntil(() => env.status(id) === "idle");
    // Never applied to the call the agent makes again: the old request ended undecided.
    const [ended] = env.items(id, ["approval_request"]);
    expect(ended).toMatchObject({ status: "cancelled" });
    expect(ended?.kind === "approval_request" && ended.decision).toBeUndefined();
    expect(env.notes(id)).toEqual(["waiting_stop", "woken", "answer_woke"]);
  });

  it("a question: its answer goes to the agent with the resume, so it doesn't ask again", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    // A turn held open (the scripted approval), with the agent's question in it.
    await env.send(id, "[approval] pick a colour");
    await waitUntil(() => env.status(id) === "waiting");
    ask(id, "req-colour", false);
    await after(5);
    expect(box.state).toBe("stopped");
    const [item] = inbox(id).filter((i) => i.kind === "question");
    expect(item?.body).toContain(INBOX_STOPPED_QUESTION);

    await env.server.services.sessions.respond(id, answerOf("req-colour", "blue"));
    expect(box.state).toBe("running");
    const carried = carriedContinueMessage("Q: Which colour?\nA: blue");
    await waitUntil(() => userTexts(id).includes(carried));
    expect(userTexts(id)).not.toContain(RESTART_CONTINUE_MESSAGE);
    await waitUntil(() => env.status(id) === "idle");
    // The answer is where the question was asked, and the inbox item is resolved with it.
    const [question] = env.items(id, ["user_question"]);
    expect(question).toMatchObject({ status: "completed", answers: { q1: ["blue"] } });
    expect(env.server.services.inbox.find(item?.id ?? "")?.status).toBe("resolved");
    expect(env.notes(id)).toEqual(["waiting_stop", "woken", "answer_carried"]);
  });

  it("a question the project manager answered says so to the agent (review of C7, M2)", async () => {
    const id = await env.started();
    await env.send(id, "[approval] pick a colour");
    await waitUntil(() => env.status(id) === "waiting");
    ask(id, "req-pm", false);
    await after(5);
    await env.server.services.sessions.respond(id, answerOf("req-pm", "green"), "pm");
    const carried = carriedContinueMessage("Q: Which colour?\nA: green", "pm");
    expect(carried).toContain("The project manager answered your question");
    await waitUntil(() => userTexts(id).includes(carried));
    expect(userTexts(id).some((t) => t.includes("The user answered"))).toBe(false);
  });

  it("a question CodeDen asked that outlived its turn: the answer is a message, which wakes the sandbox", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    ask(id, "req-later", true);
    expect(env.status(id)).toBe("idle");
    await after(5);
    expect(box.state).toBe("stopped");
    expect(inbox(id).find((i) => i.kind === "question")?.body).toContain(INBOX_STOPPED_QUESTION);

    await env.server.services.sessions.respond(id, answerOf("req-later", "green"));
    expect(box.state).toBe("running");
    await waitUntil(() =>
      userTexts(id).includes("Answer to your earlier question:\nQ: Which colour?\nA: green"),
    );
    await waitUntil(() => env.status(id) === "idle");
  });

  it("an answer the gate refuses records nothing: the question stays open to answer again", async () => {
    const id = await env.started();
    await env.send(id, "[approval] pick a colour");
    await waitUntil(() => env.status(id) === "waiting");
    ask(id, "req-held", false);
    await after(5);
    expect(env.boxOf(id).state).toBe("stopped");
    await env.settings({ concurrency: 1 });
    // Another session's sandbox takes the only slot.
    const other = await env.started({ input: { text: "other work", attachments: [] } });
    expect(env.boxOf(other).state).toBe("running");
    await expect(
      env.server.services.sessions.respond(id, answerOf("req-held", "red")),
    ).rejects.toMatchObject({ code: "cap_reached" });
    const question = env.items(id, ["user_question"])[0];
    expect(question).toMatchObject({ status: "in_progress" });
    expect(env.boxOf(id).state).toBe("stopped");
  });
});
