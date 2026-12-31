import type { BillingMode, SubagentCost } from "@codeden/contracts";
import { money, subagentCostText } from "@/components/usage/format";
import { plural } from "@/lib/format";
import type { SubagentRun, SubagentState } from "@/lib/transcript/subagents";

/** The heading's counts, in this order; the ones at zero are left out. */
const COUNTED: SubagentState[] = ["running", "finished", "failed", "stopped"];

export interface SubagentsSummary {
  /** "2 running · 9 finished · 1 failed · ≈ $1.84". */
  text: string;
  /** What the sum is and what it leaves out; null while no ended run has a cost. */
  note: string | null;
}

/**
 * The Subagents section's heading. The sum adds what the ended runs cost (each counts its own
 * calls only, so nested runs aren't counted twice). That is part of the session's cost, which
 * already holds it, and the note says so. `costs` is undefined until the session's usage is read.
 */
export function subagentsSummary(
  runs: readonly SubagentRun[],
  costs: readonly SubagentCost[] | undefined,
  billing: BillingMode,
): SubagentsSummary {
  const counts = COUNTED.flatMap((state) => {
    const n = runs.filter((r) => r.state === state).length;
    return n > 0 ? [`${n} ${state}`] : [];
  });
  const ended = runs.filter((r) => r.state !== "running");
  const byItem = new Map((costs ?? []).map((c) => [c.itemId, c]));
  const priced = ended.flatMap((r) => {
    const cost = byItem.get(r.item.id);
    return cost && subagentCostText(cost) !== null ? [cost] : [];
  });
  if (priced.length === 0) return { text: counts.join(" · "), note: null };

  const total = priced.reduce((sum, c) => sum + c.costUsd, 0);
  const estimated = priced.some((c) => c.costSource === "estimated");
  const without = ended.length - priced.length;
  const kind = billing === "subscription" ? "API-equivalent cost" : "Cost";
  return {
    text: [...counts, money(total, estimated)].join(" · "),
    note: [
      `${kind}, already part of the session's total`,
      ...(without > 0 ? [`no cost for ${plural(without, "ended subagent")}`] : []),
    ].join(" · "),
  };
}
