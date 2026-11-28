import type { HardenLedgerStatus } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { sandboxesKey } from "./use-sandboxes";

/**
 * The compute ledger can't be read, or is missing (design §10.3): no new sandbox starts on a
 * backend with a spending cap until it reads again. "Start a new ledger" sets the old file aside
 * (never deletes it) and starts counting from zero; this computer only.
 */
export function LedgerNotice({
  ledger,
  remote,
}: {
  ledger: HardenLedgerStatus | undefined;
  remote: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: () => client.hardenSandboxes.startNewLedger(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sandboxesKey });
      toast.success("A new compute ledger was started; the old file was set aside");
    },
    onError: (e) => toast.error("No new ledger", { description: e.message }),
  });
  if (!ledger || ledger.state === "ok") return null;
  return (
    <div
      role="alert"
      className="mb-6 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-[13px]"
      data-testid="sandbox-ledger-problem"
    >
      <p className="font-medium">
        {ledger.state === "missing"
          ? "The compute ledger is missing"
          : "The compute ledger can't be read"}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{ledger.reason}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Until it reads again, no new sandbox starts on a cloud backend: its spending can't be
        counted, and nothing is counted as zero.
      </p>
      <Button
        size="sm"
        variant="outline"
        className="mt-2"
        disabled={remote || start.isPending}
        onClick={() => start.mutate()}
        data-testid="sandbox-ledger-start-over"
      >
        Start a new ledger
      </Button>
      {remote && (
        <span className="ml-2 text-2xs text-muted-foreground">
          Only the computer running the app can do this.
        </span>
      )}
    </div>
  );
}
