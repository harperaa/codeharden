import type { HardenBackendSpend, HardenUncountableRun } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { NumberField } from "@/components/common/number-field";
import { SettingRow } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { sandboxesKey } from "./use-sandboxes";

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "box-1, 15 Jan 2026, 09:00 to 15 Jan 2026, 10:00". */
export function runLabel(run: HardenUncountableRun): string {
  return `${run.sandbox}, ${when(run.startedAt)} to ${when(run.endedAt)}`;
}

/**
 * The way out of a month that can't be counted (review fixes 2): a finished run whose cost
 * couldn't be priced or bounded is named, and the person enters what the provider billed for it,
 * from their bill. Nothing is counted as zero meanwhile. This computer only: from another device
 * the row explains where to do it.
 */
export function SettleRun({
  spend,
  label,
  remote,
}: {
  spend: HardenBackendSpend;
  label: string;
  remote: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState<number | null>(null);
  const run = spend.uncountableRun;
  const settle = useMutation({
    mutationFn: (amountUsd: number) =>
      client.hardenSandboxes.settleRun({
        backend: spend.backend,
        runId: (run as HardenUncountableRun).runId,
        amountUsd,
      }),
    onSuccess: () => {
      setAmount(null);
      void queryClient.invalidateQueries({ queryKey: sandboxesKey });
      toast.success("The run was booked at the figure you entered");
    },
    onError: (e) => toast.error("Not booked", { description: e.message }),
  });
  if (!run) return null;
  return (
    <SettingRow
      label="What this run cost ($)"
      help={
        remote
          ? `A run of ${runLabel(run)} can't be priced or bounded. Enter what ${label} billed for it on the computer running the app.`
          : `A run of ${runLabel(run)} can't be priced or bounded, so this month can't be counted. Enter what ${label} billed for it, from your bill; the month then counts again.`
      }
    >
      <div className="flex items-center gap-2" data-testid="sandbox-settle-run">
        <NumberField
          wrapperClassName="w-24"
          className="h-8 text-xs"
          optional
          decimal
          min={0}
          max={100_000}
          aria-label={`What the run of ${run.sandbox} cost in dollars`}
          disabled={remote}
          value={amount}
          onChange={setAmount}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={remote || amount === null || settle.isPending}
          onClick={() => amount !== null && settle.mutate(amount)}
        >
          Book it
        </Button>
      </div>
    </SettingRow>
  );
}
