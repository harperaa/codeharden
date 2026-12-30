import { describe, expect, it } from "vitest";
import { EventEnvelope, messageFrom, QueuedMessage } from "../src";
import { ts } from "./fixtures";

const askedFor = { sessionId: "s-orc", itemId: "i-7", at: ts };

describe("whose idea factory work was", () => {
  it("round-trips with the message passed on and with the issue filed for it", () => {
    const queued = QueuedMessage.parse(
      JSON.parse(
        JSON.stringify({
          id: "q1",
          sessionId: "s-pm",
          input: { ...messageFrom("orchestrator", "Add it"), relayedForUser: true, askedFor },
          from: "orchestrator",
          createdAt: ts,
        }),
      ),
    );
    expect(queued.input.askedFor).toEqual(askedFor);

    const request = { projectId: "p1", issueNumber: 12, askedFor };
    const event = EventEnvelope.parse({
      seq: 1,
      type: "factory.request.recorded",
      sessionId: null,
      ts,
      payload: { request },
    });
    expect(event.type === "factory.request.recorded" && event.payload.request).toEqual(request);
  });
});
