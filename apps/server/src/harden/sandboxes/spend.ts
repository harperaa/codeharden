import {
  type CloudBackendId,
  type CloudBackendSettings,
  type HardenBackendSpend,
  hardenSandboxPrice,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import type { ComputeLedger } from "./compute";

/** Where a person raises a cap or starts a new ledger. */
const ON_THE_PAGE = "Settings › Sandboxes";

/** A spend at or above this share of the cap is a warning. */
const WARN_SHARE = 0.8;

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The first day of the month after `month` (`YYYY-MM-01`). */
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/**
 * The monthly spending cap of each cloud backend (design §14, question 3): what its sandboxes
 * cost this month against the cap set on the Sandboxes page. It fails closed: when the ledger
 * can't be read, or the backend's cost can't be estimated (no price and no reported dollars),
 * the spending is `unknown` and treated as reached. Nothing unknown is counted as zero.
 */
export class SpendingCaps {
  constructor(
    private readonly deps: {
      ledger: ComputeLedger;
      settings: (backend: CloudExecutionBackend) => CloudBackendSettings;
    },
  ) {}

  /** Whether the backend's cost can be told at all: a price row, or dollars it reports. */
  private priced(backend: CloudExecutionBackend): boolean {
    return (
      hardenSandboxPrice(backend.id) !== null || backend.driver.capabilities().usage.cost !== "none"
    );
  }

  spend(backend: CloudExecutionBackend): HardenBackendSpend {
    const { month } = this.deps.ledger.today();
    const cap = this.deps.settings(backend).monthlyCapUsd;
    const label = backend.driver.label;
    const base = { backend: backend.id as CloudBackendId, month, capUsd: cap };
    if (!this.priced(backend)) {
      return {
        ...base,
        monthUsd: null,
        state: "unknown",
        reason: `CodeHarden has no price for ${label}, so what its sandboxes cost can't be estimated`,
      };
    }
    let monthUsd: number;
    try {
      monthUsd = this.deps.ledger.monthUsd(backend.id);
    } catch (error) {
      return { ...base, monthUsd: null, state: "unknown", reason: errorMessage(error) };
    }
    if (cap === null) return { ...base, monthUsd, state: "off", reason: null };
    if (monthUsd >= cap) {
      return {
        ...base,
        monthUsd,
        state: "reached",
        reason: `${label} reached its monthly spending cap: ${usd(monthUsd)} of ${usd(cap)} this month (estimated). No new sandbox starts there until ${nextMonth(month)}; raise the cap in ${ON_THE_PAGE}`,
      };
    }
    if (monthUsd >= cap * WARN_SHARE) {
      return {
        ...base,
        monthUsd,
        state: "warning",
        reason: `${label} is at ${usd(monthUsd)} of its ${usd(cap)} monthly cap (estimated)`,
      };
    }
    return { ...base, monthUsd, state: "ok", reason: null };
  }

  /** Why no new sandbox may start on the backend now; null when one may. */
  refusal(backend: CloudExecutionBackend): string | null {
    const spend = this.spend(backend);
    return spend.state === "reached" || spend.state === "unknown" ? spend.reason : null;
  }
}
