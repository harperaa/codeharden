import type { HardenLedgerStartOver, HardenLedgerStatus } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { sandboxesKey } from "./use-sandboxes";

const usd = (n: number) => `$${n.toFixed(2)}`;

/** What the toast says once a new ledger was started: what was carried, or that nothing was. */
export function startedOverText(result: HardenLedgerStartOver): string {
  if (!result.readable) {
    return "The old file couldn't be opened, so nothing of this month was carried over: each backend's spending cap counts from $0 again this month.";
  }
  const total = result.carried.reduce((a, c) => a + c.monthUsd, 0);
  return `This month's spending in the old file (${usd(total)}, estimated) was carried into the new ledger, so the caps don't restart from $0.`;
}

/**
 * The compute ledger can't be read, or is missing (design §10.3): no new sandbox starts on a
 * backend with a spending cap until it reads again. "Start a new ledger" asks first, saying
 * plainly what happens to this month's cap: the old file is set aside (never deleted); when it
 * still opens, this month's spending in it is carried over, and when it doesn't, the cap counts
 * from $0 again. This computer only.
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
  const [asking, setAsking] = useState(false);
  const start = useMutation({
    mutationFn: () => client.hardenSandboxes.startNewLedger(),
    onSuccess: (result) => {
      setAsking(false);
      void queryClient.invalidateQueries({ queryKey: sandboxesKey });
      toast.success("A new compute ledger was started; the old file was set aside", {
        description: startedOverText(result),
      });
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
        onClick={() => setAsking(true)}
        data-testid="sandbox-ledger-start-over"
      >
        Start a new ledger
      </Button>
      {remote && (
        <span className="ml-2 text-2xs text-muted-foreground">
          Only the computer running the app can do this.
        </span>
      )}
      <Dialog open={asking} onOpenChange={(open) => !start.isPending && setAsking(open)}>
        <DialogContent data-testid="sandbox-ledger-confirm">
          <DialogHeader>
            <DialogTitle>Start a new compute ledger?</DialogTitle>
            <DialogDescription>
              The old file is set aside, never deleted, so it can still be recovered by hand.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs text-muted-foreground">
            <p>
              If the old file can still be opened, this month's spending in it is carried into the
              new ledger, so the spending caps don't restart from $0.
            </p>
            <p className="font-medium text-foreground">
              If it can't be opened, nothing of this month is carried over: each backend's monthly
              spending cap counts from $0 again, and sandboxes can start until they reach it again.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={start.isPending} onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              disabled={start.isPending}
              onClick={() => start.mutate()}
              data-testid="sandbox-ledger-confirm-start"
            >
              {start.isPending ? "Starting…" : "Start a new ledger"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
