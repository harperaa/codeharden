import type { CloudAccountPlan, CloudBackendSettings } from "@codeden/contracts";
import { SettingRow } from "@/components/settings/settings-ui";

const select =
  "h-8 rounded-md border border-border bg-background px-2 text-xs disabled:cursor-not-allowed disabled:opacity-50";

const labelOf = (plan: CloudAccountPlan, id: string | null) =>
  plan.options.find((o) => o.id === id)?.label ?? id ?? "";

/**
 * The words under a backend's plan: where the plan in use comes from, what it changes, and,
 * when the plan read from the provider differs from the one a person stated, that the read one
 * is used. Pure, for the card and its tests.
 */
export function planHelp(plan: CloudAccountPlan, remote: boolean): string {
  const parts: string[] = [];
  if (plan.source === "read") {
    parts.push(`Read from the provider: ${labelOf(plan, plan.read)}.`);
    if (plan.stated && plan.stated !== plan.read) {
      parts.push(
        `You stated ${labelOf(plan, plan.stated)}; the plan read from the provider is used.`,
      );
    }
  } else {
    if (plan.readFailure) parts.push(plan.readFailure);
    parts.push(
      plan.source === "stated"
        ? `Using ${labelOf(plan, plan.stated)}, stated by you, until it can be read.`
        : "Until it is read or you state it, data transfer is priced at the region's rate and runs are capped at the shortest.",
    );
  }
  parts.push(plan.effect);
  parts.push("Default: the plan Test connection reads; none stated.");
  if (remote && plan.source !== "read") {
    parts.push("Stating a plan is done on the computer running the app; clearing it isn't.");
  }
  return parts.join(" ");
}

/** What the plan row shows beside its label: the plan in use, or that it couldn't be read. */
export function planValueText(plan: CloudAccountPlan): string {
  if (plan.source === "read") return labelOf(plan, plan.read);
  if (plan.source === "stated") return `${labelOf(plan, plan.stated)} (stated by you)`;
  return "Couldn't be read";
}

/**
 * A backend's account plan on its card, where the plan changes what is counted or allowed
 * (`CloudAccountPlan`): the plan read from the provider, or, while it can't be read, a choice
 * to state it. Nothing for a backend whose plan doesn't matter.
 */
export function PlanRow({
  plan,
  settings,
  remote,
  onChange,
}: {
  plan: CloudAccountPlan | null | undefined;
  settings: CloudBackendSettings;
  remote: boolean;
  onChange: (patch: Partial<CloudBackendSettings>) => void;
}) {
  if (!plan) return null;
  const stated = settings.statedPlan ?? "";
  return (
    <SettingRow
      label="Plan"
      help={<span data-testid="sandbox-plan-help">{planHelp(plan, remote)}</span>}
    >
      <div className="flex items-center gap-2" data-testid="sandbox-plan">
        <span className="text-xs" data-testid="sandbox-plan-value">
          {planValueText(plan)}
        </span>
        {plan.source !== "read" && (
          <select
            aria-label="State the plan"
            className={select}
            value={stated}
            onChange={(e) => onChange({ statedPlan: e.target.value || null })}
            data-testid="sandbox-plan-stated"
          >
            <option value="">Not stated</option>
            {plan.options.map((o) => (
              <option key={o.id} value={o.id} disabled={remote && o.id !== stated}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </SettingRow>
  );
}
