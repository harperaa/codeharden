import { Settings } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { invites, needsIntroduction } from "@/components/den/welcome/once";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const settings = (setup: object, den: object = {}) => Settings.parse({ setup, den });
/** Someone who has used CodeDen since before the Den existed. */
const existing = { completed: true, completedAt: "2026-11-01T09:00:00.000Z" };
const at = "2026-12-24T11:00:00.000Z";

describe("the Den asks and explains once", () => {
  it("keeps the full app for people who already use CodeDen, and invites them", () => {
    const before = settings(existing);
    expect(before.den.home).toBe("full");
    expect(invites(before, NOW)).toBe(true);
    expect(invites(settings({ completed: true, completedAt: null }), NOW)).toBe(true);
  });

  it("never invites again once asked, introduced or decided", () => {
    for (const den of [{ invitedAt: at }, { introducedAt: at }, { home: "den" }])
      expect(invites(settings(existing, den), NOW)).toBe(false);
  });

  it("leaves people alone who are in setup, or only just out of it", () => {
    expect(invites(settings({ completed: false }), NOW)).toBe(false);
    expect(invites(settings({ completed: true, completedAt: at }), NOW)).toBe(false);
  });

  it("introduces the Den on the first visit only", () => {
    expect(needsIntroduction(settings(existing))).toBe(true);
    expect(needsIntroduction(settings(existing, { introducedAt: at }))).toBe(false);
    expect(needsIntroduction(settings({ completed: false }))).toBe(false);
  });
});
