import type {
  HardenBackendSpend,
  HardenComputeQuery,
  HardenComputeReport,
  HardenPlacement,
  HardenSandboxStats,
} from "@codeden/contracts";

/**
 * What sandboxes cost in the mock client (cloud sandboxes phase C4): the scripted backend's
 * month so far, the Usage page's compute section and a running sandbox's live figures. Fixed
 * figures, so the page and its stories read the same every time.
 */

/** What the scripted backend's sandboxes cost this month in the mock. */
export const MOCK_MONTH_USD = 6.42;

/** The month's spending against `capUsd` (null: no cap), as the server says it. */
export function mockSpend(capUsd: number | null, monthUsd = MOCK_MONTH_USD): HardenBackendSpend {
  const month = `${new Date().toISOString().slice(0, 7)}-01`;
  const base = {
    backend: "fake-sandbox" as const,
    month,
    monthUsd,
    capUsd,
    liveBound: false,
    uncountableRun: null,
  };
  const usd = (n: number) => `$${n.toFixed(2)}`;
  if (capUsd === null) return { ...base, state: "off", reason: null };
  if (monthUsd >= capUsd) {
    return {
      ...base,
      state: "reached",
      reason: `Scripted sandboxes reached its monthly spending cap: ${usd(monthUsd)} of ${usd(capUsd)} this month (estimated). No new sandbox or turn starts there until next month; raise the cap in Settings › Sandboxes`,
    };
  }
  if (monthUsd >= capUsd * 0.8) {
    return {
      ...base,
      state: "warning",
      reason: `Scripted sandboxes is at ${usd(monthUsd)} of its ${usd(capUsd)} monthly cap (estimated)`,
    };
  }
  return { ...base, state: "ok", reason: null };
}

/** A cloud place with the spending cap applied: refused, with its reason, when it is reached. */
export function withSpendingCap(
  place: HardenPlacement,
  spend: HardenBackendSpend,
): HardenPlacement {
  if (!place.available || (spend.state !== "reached" && spend.state !== "unknown")) return place;
  return {
    ...place,
    available: false,
    code: "spending_cap",
    reason: spend.reason,
    fix: null,
    fixPage: "sandboxes",
  };
}

const HOUR = 3_600_000;

export function mockComputeReport(query: HardenComputeQuery): HardenComputeReport {
  return {
    query,
    ledger: { state: "ok", reason: null },
    totalUsd: 6.42,
    estimated: true,
    bySession: [
      {
        key: "s-checkout",
        label: "Fix the flaky checkout test",
        runs: 3,
        wallMs: 9.5 * HOUR,
        costUsd: 3.81,
        live: true,
      },
      {
        key: "s-login",
        label: "Fix login redirect",
        runs: 2,
        wallMs: 4 * HOUR,
        costUsd: 2.49,
        live: false,
      },
      {
        key: "s-csv",
        label: "Add CSV export",
        runs: 1,
        wallMs: 0.4 * HOUR,
        costUsd: 0.12,
        live: false,
      },
    ],
    byProject: [
      {
        key: "p-storefront",
        label: "storefront",
        runs: 6,
        wallMs: 13.9 * HOUR,
        costUsd: 6.42,
        live: true,
      },
    ],
    bySource: [
      { key: "user", label: "You", runs: 4, wallMs: 10 * HOUR, costUsd: 4.1, live: true },
      { key: "factory", label: "Factory", runs: 2, wallMs: 3.9 * HOUR, costUsd: 2.32, live: false },
    ],
  };
}

export function mockSandboxStats(sessionId: string, running: boolean): HardenSandboxStats {
  if (!running) return { sessionId, stats: null, reason: "The sandbox isn't running" };
  return {
    sessionId,
    reason: null,
    stats: {
      available: true,
      reason: null,
      cpuUsageUsec: 812_000_000,
      cpuLimit: 2,
      memoryBytes: 1_288_490_189,
      memoryLimitBytes: 4_294_967_296,
      diskUsedBytes: 3_221_225_472,
      diskTotalBytes: 21_474_836_480,
      load1: 0.64,
      at: new Date().toISOString(),
    },
  };
}
