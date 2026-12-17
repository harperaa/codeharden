import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VerificationProjectSettings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  VERIFICATION_SETTINGS_FILE,
  VerificationSettingsStore,
} from "../src/harden/verification/settings";

/** Verification phase 1: `<home>/harden-verification.json` (design §6). */

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-verification-settings-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const file = () => join(home, VERIFICATION_SETTINGS_FILE);

describe("VerificationSettingsStore", () => {
  it("gives the defaults, mode off, without writing a file", () => {
    const store = new VerificationSettingsStore(home);
    const settings = store.project("p1");
    expect(settings.mode).toBe(false);
    expect(settings.localTests).toEqual({ test: null, testRelated: null, confirmedAt: null });
    expect(settings.ciCauseNames.test_failure).toEqual(["test"]);
    expect(settings.ciChecks).toBeNull();
    expect([
      settings.waitForReviewMinutes,
      settings.stallMinutes,
      settings.ciPendingMinutes,
    ]).toEqual([10, 30, 120]);
    expect(store.problem()).toBeNull();
    expect(existsSync(file())).toBe(false);
  });

  it("writes a project's settings whole, 0600, and reads them back in a new store", () => {
    const store = new VerificationSettingsStore(home);
    const next = VerificationProjectSettings.parse({ mode: true, stallMinutes: 45 });
    store.setProject("p1", next);
    store.setProject("p2", VerificationProjectSettings.parse({}));
    if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file(), "utf8")).version).toBe(1);
    const again = new VerificationSettingsStore(home);
    expect(again.project("p1")).toEqual(next);
    expect(again.project("p2").mode).toBe(false);
    expect(readdirSync(home)).toEqual([VERIFICATION_SETTINGS_FILE]);
  });

  it("an unreadable file gives the defaults, and the next change keeps it aside", () => {
    writeFileSync(file(), "{ not json");
    const store = new VerificationSettingsStore(home);
    expect(store.project("p1").mode).toBe(false);
    expect(store.problem()).toContain("can't be read");
    store.setProject(
      "p1",
      VerificationProjectSettings.parse({ mode: true }),
      new Date("2026-12-06T12:00:00Z"),
    );
    expect(store.problem()).toBeNull();
    expect(readdirSync(home).sort()).toEqual(
      [
        VERIFICATION_SETTINGS_FILE,
        `${VERIFICATION_SETTINGS_FILE}.corrupt-2026-12-06T12-00-00-000Z`,
      ].sort(),
    );
    expect(new VerificationSettingsStore(home).project("p1").mode).toBe(true);
  });

  it("refuses invalid settings", () => {
    const store = new VerificationSettingsStore(home);
    expect(() =>
      store.setProject("p1", { ...VerificationProjectSettings.parse({}), stallMinutes: 0 }),
    ).toThrow();
    expect(existsSync(file())).toBe(false);
  });
});
