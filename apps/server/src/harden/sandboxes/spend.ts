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
 * can't be read, the backend has no price for its region and reports no dollars itself, or a
 * run's cost can't even be bounded, the spending is `unknown` and treated as reached. Runs still
 * going count at their upper bound (`ComputeLedger.capMonth`). Nothing unknown counts as zero.
 */
export class SpendingCaps {
  constructor(
    private readonly deps: {
      ledger: ComputeLedger;
      settings: (backend: CloudExecutionBackend) => CloudBackendSettings;
    },
  ) {}

  /**
   * Why the backend's cost can't be told for new sandboxes, or null: it needs a price row for
   * the region its new sandboxes get, or to report dollars itself.
   */
  private unpriced(backend: CloudExecutionBackend): string | null {
    if (backend.driver.capabilities().usage.cost !== "none") return null;
    const { region } = this.deps.settings(backend);
    if (hardenSandboxPrice(backend.id, region) !== null) return null;
    const where = region ? `in ${region}` : "in its default region";
    return `CodeHarden has no price for ${backend.driver.label} ${where}, so what its sandboxes cost can't be estimated: choose a region it has a price for in ${ON_THE_PAGE}`;
  }

  spend(backend: CloudExecutionBackend): HardenBackendSpend {
    const { month } = this.deps.ledger.today();
    const cap = this.deps.settings(backend).monthlyCapUsd;
    const label = backend.driver.label;
    const base = {
      backend: backend.id as CloudBackendId,
      month,
      capUsd: cap,
      liveBound: false,
      uncountableRun: null,
    };
    const unknown = (reason: string): HardenBackendSpend => ({
      ...base,
      monthUsd: null,
      state: "unknown",
      reason,
    });
    const unpriced = this.unpriced(backend);
    if (unpriced) return unknown(unpriced);
    let counted: ReturnType<ComputeLedger["capMonth"]>;
    try {
      counted = this.deps.ledger.capMonth(backend.id);
    } catch (error) {
      return unknown(errorMessage(error));
    }
    const run = counted.uncountable;
    if (run) {
      if (run.live) {
        return unknown(
          `A run of ${run.sandbox} on ${label} that is still going can't be priced or bounded, so this month's spending can't be counted until it ends`,
        );
      }
      const { live: _live, ...named } = run;
      return {
        ...unknown(
          `A run of ${run.sandbox} on ${label} can't be priced or bounded, so this month's spending can't be counted. Enter what ${label} billed for it in ${ON_THE_PAGE} (on this computer), and the month counts again`,
        ),
        uncountableRun: named,
      };
    }
    const monthUsd = counted.usd;
    const spent = { ...base, monthUsd, liveBound: counted.liveBound };
    const est = counted.liveBound
      ? "estimated; runs still going counted at the most they can cost"
      : "estimated";
    if (cap === null) return { ...spent, state: "off", reason: null };
    if (monthUsd >= cap) {
      return {
        ...spent,
        state: "reached",
        reason: `${label} reached its monthly spending cap: ${usd(monthUsd)} of ${usd(cap)} this month (${est}). No new sandbox or turn starts there until ${nextMonth(month)}; raise the cap in ${ON_THE_PAGE}`,
      };
    }
    if (monthUsd >= cap * WARN_SHARE) {
      return {
        ...spent,
        state: "warning",
        reason: `${label} is at ${usd(monthUsd)} of its ${usd(cap)} monthly cap (${est})`,
      };
    }
    return { ...spent, state: "ok", reason: null };
  }

  /** Why no new paid work may start on the backend now; null when it may. */
  refusal(backend: CloudExecutionBackend): string | null {
    const spend = this.spend(backend);
    return spend.state === "reached" || spend.state === "unknown" ? spend.reason : null;
  }
}
