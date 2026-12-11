import { describe, expect, it } from "vitest";
import {
  HARDEN_PROXY_KEYS,
  HARDEN_SWAP_PENDING,
  HardenLiveSandboxes,
  HardenMustStopBookState,
  HardenMustStopRepairResult,
} from "../src/index";

/** The last fix round's contracts: the must-stop record's state (minor 1) and the swap's words. */

describe("the must-stop record's state (minor 1)", () => {
  it("round-trips both states, on the live list and the repair's answer", () => {
    const unreadable = {
      state: "unreadable" as const,
      since: "2026-11-29T10:00:00.000Z",
      setAsideAs: null,
    };
    const repaired = {
      ...unreadable,
      state: "repaired" as const,
      setAsideAs: "must-stop.json.unreadable-1",
    };
    for (const state of [unreadable, repaired]) {
      expect(HardenMustStopBookState.parse(JSON.parse(JSON.stringify(state)))).toEqual(state);
    }
    const list = { remote: false, sandboxes: [], problems: [], mustStopBook: unreadable };
    expect(HardenLiveSandboxes.parse(JSON.parse(JSON.stringify(list)))).toEqual(list);
    // A server from before this round sends none: it reads fine.
    expect(
      HardenLiveSandboxes.parse({ remote: false, sandboxes: [], problems: [] }).mustStopBook,
    ).toBeUndefined();
    expect(HardenMustStopRepairResult.parse({ book: null })).toEqual({ book: null });
    expect(HardenMustStopRepairResult.parse({ book: repaired })).toEqual({ book: repaired });
  });

  it("refuses a state it doesn't know", () => {
    expect(
      HardenMustStopBookState.safeParse({
        state: "ok",
        since: "2026-11-29T10:00:00.000Z",
        setAsideAs: null,
      }).success,
    ).toBe(false);
  });
});

describe("the swap's words (minor 6)", () => {
  it("never claim the swap was confirmed by a turn", () => {
    expect(HARDEN_SWAP_PENDING).toMatch(/not that the key is swapped in/);
    for (const key of HARDEN_PROXY_KEYS) expect(key.note).not.toMatch(/swap itself is confirmed/);
  });
});
