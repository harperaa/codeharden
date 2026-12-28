import {
  type CloudBackendSettings,
  HARDEN_DEFAULT_HOURLY_WARN_USD,
  HARDEN_DEFAULT_MONTHLY_CAP_USD,
  type HardenBackendSpend,
} from "@codeden/contracts";
import { NumberField } from "@/components/common/number-field";
import { SettingRow } from "@/components/settings/settings-ui";
import { cn } from "@/lib/utils";
import { SettleRun } from "./settle-run";

const field = { wrapperClassName: "w-24", className: "h-8 text-xs" };

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * "$6.42 of $20.00 this month (estimated)", or why it can't be told. Runs still going are
 * counted at the most they can cost so far, and the text says so.
 */
export function spendText(spend: HardenBackendSpend): string {
  if (spend.monthUsd === null) return spend.reason ?? "This month's spending can't be counted";
  const est = spend.liveBound ? "estimated, runs still going at most" : "estimated";
  if (spend.capUsd === null) return `${usd(spend.monthUsd)} this month (${est}), no cap`;
  return `${usd(spend.monthUsd)} of ${usd(spend.capUsd)} this month (${est})`;
}

/**
 * A backend's spending rows on the Sandboxes page (design §14, question 3): the month so far
 * against the cap, the monthly cap and the per-session hourly warning. Raising either, or
 * clearing it, is this computer only (the server refuses another device's); lowering is open.
 */
export function SpendRows({
  settings,
  spend,
  label,
  remote,
  onChange,
}: {
  settings: CloudBackendSettings;
  spend: HardenBackendSpend | undefined;
  /** The backend's name, for the uncountable run's row. */
  label: string;
  remote: boolean;
  onChange: (patch: Partial<CloudBackendSettings>) => void;
}) {
  const refused = spend?.state === "reached" || spend?.state === "unknown";
  const onlyLower = remote ? " From another device it can only be lowered." : "";
  return (
    <>
      <SettingRow
        label="This month"
        help={
          refused ? (
            <span data-testid="sandbox-spend-reason">{spend?.reason}</span>
          ) : (
            "From the compute ledger: usage the provider reports, priced from a dated table, and the snapshot storage it keeps (each stopped sandbox's disk and the runner image), booked a day at a time. A run still going counts as if every vCPU were busy, until its usage is in."
          )
        }
      >
        <span
          data-testid="sandbox-spend"
          data-state={spend?.state ?? "unknown"}
          className={cn(
            "text-xs tabular-nums",
            refused && "font-medium text-destructive",
            spend?.state === "warning" && "text-status-waiting",
          )}
        >
          {spend ? spendText(spend) : "Checking…"}
        </span>
      </SettingRow>
      {spend?.uncountableRun && <SettleRun spend={spend} label={label} remote={remote} />}
      <SettingRow
        label="Monthly spending cap ($)"
        help={`At the cap no new sandbox or turn starts, and at the next minute's tick every running sandbox stops except one running a turn, which stops once the turn ends (or at its run's expiry). A session waiting on you keeps its place and resumes when the cap allows. Any amount in dollars and cents; empty: no cap. Default: ${usd(HARDEN_DEFAULT_MONTHLY_CAP_USD)}.${onlyLower}`}
      >
        <NumberField
          {...field}
          optional
          decimal
          min={0.01}
          max={100_000}
          aria-label="Monthly spending cap in dollars"
          value={settings.monthlyCapUsd}
          onChange={(monthlyCapUsd) => onChange({ monthlyCapUsd })}
        />
      </SettingRow>
      <SettingRow
        label="Warn at ($ an hour)"
        help={`A session's timeline is warned once its sandbox costs this much an hour. Empty: no warning. Default: ${usd(HARDEN_DEFAULT_HOURLY_WARN_USD)}.${onlyLower}`}
      >
        <NumberField
          {...field}
          optional
          decimal
          min={0.01}
          max={10_000}
          aria-label="Hourly cost warning in dollars"
          value={settings.hourlyWarnUsd}
          onChange={(hourlyWarnUsd) => onChange({ hourlyWarnUsd })}
        />
      </SettingRow>
    </>
  );
}
