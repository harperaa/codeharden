import { describe, expect, it } from "vitest";
import {
  HARDEN_STORAGE_INBOX_ID,
  HardenSettings,
  InboxItemKind,
  RetryWaitingResult,
  StorageAdmission,
  StorageReport,
} from "../src/index";

/** #224: what Settings → Storage & runners and the inbox read about refused starts. */
describe("storage admission contracts (#224)", () => {
  it("round-trips the admission status", () => {
    const status: StorageAdmission = {
      state: "blocked",
      reason: "Workspace storage budget reached",
      totalBytes: 68 * 1024 ** 3,
      measuredAt: "2026-12-18T05:00:00.000Z",
      budgetGiB: 20,
      budgetSet: true,
      freeBytes: 200 * 1024 ** 3,
      reserveGiB: 10,
      waiting: 3,
      orphaned: 1,
    };
    expect(StorageAdmission.parse(JSON.parse(JSON.stringify(status)))).toEqual(status);
    const never = { ...status, state: "ok", reason: null, totalBytes: null, measuredAt: null };
    expect(StorageAdmission.parse(never)).toEqual(never);
    expect(() => StorageAdmission.parse({ ...status, state: "full" })).toThrow();
  });

  it("round-trips the retry result", () => {
    expect(RetryWaitingResult.parse({ retried: 2, relaunched: 1 })).toEqual({
      retried: 2,
      relaunched: 1,
    });
    expect(() => RetryWaitingResult.parse({ retried: -1, relaunched: 0 })).toThrow();
  });

  it("has an inbox kind and a fixed id for the one item", () => {
    expect(InboxItemKind.parse("storage_blocked")).toBe("storage_blocked");
    expect(HARDEN_STORAGE_INBOX_ID).toBe("inbox:harden:storage-admission");
  });

  it("treats a budget as not set by a person until noted", () => {
    expect(HardenSettings.parse({}).storageBudgetSet).toBe(false);
    expect(HardenSettings.parse({ storageBudgetSet: true }).storageBudgetSet).toBe(true);
  });

  it("reads a storage report without sizes or a total yet, and with them", () => {
    const base = {
      rows: [],
      freeBytes: 1,
      databaseBytes: 1,
      unknown: [],
      branches: 0,
      checkpoints: 0,
      trashBytes: 0,
      artifactBytes: 0,
      usage: [],
    };
    expect(StorageReport.parse(base).totalBytes).toBeUndefined();
    const measured = { ...base, totalBytes: 5, measuredAt: "2026-12-18T05:00:00.000Z" };
    expect(StorageReport.parse(measured)).toEqual(measured);
  });
});
