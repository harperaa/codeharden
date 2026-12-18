import type { StorageAdmission } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HardDrive, RotateCcw, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";

const GiB = 1024 ** 3;
const gib = (bytes: number) => `${(bytes / GiB).toFixed(1)} GiB`;
/** The budget field of "Retention and execution" (`storage-policy.tsx`), found by its label. */
const BUDGET_FIELD = '[aria-label="Local workspace budget (GiB)"]';

function focusBudget() {
  const field = document.querySelector<HTMLElement>(BUDGET_FIELD);
  field?.scrollIntoView({ behavior: "smooth", block: "center" });
  field?.focus();
}

function summary(a: StorageAdmission): string {
  const total =
    a.totalBytes === null
      ? "Not measured yet"
      : `${gib(a.totalBytes)} of ${a.budgetGiB} GiB${a.budgetSet ? "" : " (default budget)"}`;
  const waiting = `${a.waiting} waiting`;
  const orphaned = a.orphaned ? ` · ${a.orphaned} left starting` : "";
  return `${total} · ${gib(a.freeBytes)} free (reserve ${a.reserveGiB} GiB) · ${waiting}${orphaned}`;
}

/**
 * CodeHarden (#224): whether new sessions can get a worktree, on Settings → Storage & runners.
 * Shown when starts are refused for storage, when the workspaces are past a budget nobody set, or
 * when sessions wait or were left starting; with "Retry waiting sessions" and a way to the budget.
 */
export function StorageAdmissionBanner() {
  const client = useClient();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["storage", "admission"],
    queryFn: () => client.storageAdmission(),
    refetchInterval: 30_000,
    retry: false,
  });
  const retry = useMutation({
    mutationFn: () => client.retryWaitingSessions(),
    onSuccess: (r) => {
      toast.success(
        `Retried ${r.retried} waiting ${r.retried === 1 ? "session" : "sessions"}, relaunched ${r.relaunched}`,
      );
      void queryClient.invalidateQueries({ queryKey: ["storage", "admission"] });
    },
    onError: (e) => toast.error(String(e)),
  });
  const a = query.data;
  if (!a) return null;
  if (a.state === "ok" && a.waiting === 0 && a.orphaned === 0) return null;
  const blocked = a.state === "blocked";
  const title = blocked
    ? `New sessions are waiting: ${a.reason ?? "workspace storage"}`
    : a.state === "over_default_budget"
      ? "Workspaces are past the default storage budget"
      : "Sessions are waiting to start";
  const detail = blocked
    ? "They start by themselves once there is room. Raise the budget or free space below."
    : a.state === "over_default_budget"
      ? "Nobody set a budget, so new sessions still start. Set one to have it enforced, or free space below."
      : "Retry them now if they were left behind.";
  return (
    <div
      role="status"
      className={cn(
        "mx-4 mt-4 space-y-2 rounded-lg border p-3 text-sm",
        blocked ? "border-amber-500/60 bg-amber-500/10" : "border-border bg-muted/40",
      )}
    >
      <div className="flex items-start gap-2">
        <HardDrive className={cn("mt-0.5 size-4 shrink-0", blocked && "text-amber-600")} />
        <div className="min-w-0 space-y-1">
          <p className="font-medium">{title}</p>
          <p className="text-xs text-muted-foreground">{summary(a)}</p>
          <p className="text-xs text-muted-foreground">{detail}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pl-6">
        <Button
          size="sm"
          onClick={() => retry.mutate()}
          disabled={retry.isPending || (a.waiting === 0 && a.orphaned === 0)}
        >
          <RotateCcw /> {retry.isPending ? "Retrying…" : "Retry waiting sessions"}
        </Button>
        <Button size="sm" variant="outline" onClick={focusBudget}>
          <SlidersHorizontal /> Set the budget
        </Button>
      </div>
    </div>
  );
}
