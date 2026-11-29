import { describe, expect, it } from "vitest";
import {
  HardenHandoffOptions,
  HardenHandoffResult,
  HardenHandoffsFile,
  hardenWipMessage,
  StartHardenHandoff,
} from "../src";

/** Phase C10: the handoff's API shapes and its file round-trip. */

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const link = {
  sessionId: B,
  title: "Fix login (on Vercel Sandbox)",
  backend: "vercel-sandbox" as const,
  label: "Vercel Sandbox",
  at: "2026-11-29T10:00:00.000Z",
};

describe("handoff contracts", () => {
  it("a start refuses uncommitted work unless told to commit it", () => {
    expect(StartHardenHandoff.parse({ to: "local" })).toEqual({
      to: "local",
      uncommitted: "refuse",
    });
    expect(StartHardenHandoff.parse({ to: "docker", uncommitted: "commit" }).uncommitted).toBe(
      "commit",
    );
    expect(StartHardenHandoff.safeParse({ to: "elsewhere" }).success).toBe(false);
    expect(StartHardenHandoff.safeParse({ to: "local", uncommitted: "drop" }).success).toBe(false);
  });

  it("options, results and the file round-trip", () => {
    const options = {
      sessionId: A,
      blocked: null,
      turnRunning: false,
      inFlight: false,
      branch: "codeden/fix-login",
      targets: [{ backend: "local", label: "This computer", available: true, reason: null }],
      continuedAs: link,
      continuedFrom: null,
    };
    expect(HardenHandoffOptions.parse(options)).toEqual(options);
    const result = {
      status: "started",
      from: A,
      to: link,
      branch: "codeden/fix-login",
      commit: "abc123",
      wipCommitted: true,
    };
    expect(HardenHandoffResult.parse(result)).toEqual(result);
    const file = {
      version: 1,
      handoffs: [
        {
          from: A,
          to: B,
          fromBackend: "local",
          toBackend: "vercel-sandbox",
          at: link.at,
          done: true,
        },
      ],
    };
    expect(HardenHandoffsFile.parse(file)).toEqual(file);
    expect(hardenWipMessage("Docker")).toMatch(/^wip: /);
  });
});
