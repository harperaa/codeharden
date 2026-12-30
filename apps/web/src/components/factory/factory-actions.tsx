import type { FactoryStatus } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MonitorPlay, Radar, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { IconAction } from "@/components/common/icon-action";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { checkNowHelp, LOOP_LABEL } from "./meta";

/** "Check now" and "Run scout now" (§10.1): both return the fresh status, which replaces the cached one. */
export function useFactoryRuns(f: FactoryStatus) {
  const client = useClient();
  const queryClient = useQueryClient();
  const show = (s: FactoryStatus) => queryClient.setQueryData(factoryKeys.status(f.projectId), s);
  const check = useMutation({
    mutationFn: () => client.factory.tick(f.projectId),
    onSuccess: (s) => {
      show(s);
      toast.success(`Checked: loop ${LOOP_LABEL[s.loopState].label.toLowerCase()}`);
    },
    onError: (e) => toast.error("Couldn't check the factory", { description: e.message }),
  });
  const scout = useMutation({
    mutationFn: () => client.factory.runScout(f.projectId),
    onSuccess: (s) => {
      show(s);
      toast.success("Scout round started", {
        description: "It plans what to review, then its area reviewers look at the app.",
      });
    },
    onError: (e) => {
      toast.error("Couldn't start the scout", { description: e.message });
      void queryClient.invalidateQueries({ queryKey: factoryKeys.status(f.projectId) });
    },
  });
  return { check, scout, scoutBlocked: f.scout?.runNowBlockedBy ?? null };
}

/** The same two as icon buttons, for the Factory view's toolbar. */
export function FactoryRunButtons({ f, stopped }: { f: FactoryStatus; stopped: boolean }) {
  const { check, scout, scoutBlocked: blocked } = useFactoryRuns(f);
  return (
    <>
      <IconAction
        label="Check now"
        hint={
          stopped ? (
            "The kill switch is on: the factory doesn't run."
          ) : (
            <>
              <span className="font-medium">Check now.</span>{" "}
              {checkNowHelp(f.mode === "dark_factory")}
            </>
          )
        }
        disabled={check.isPending || stopped}
        onClick={() => check.mutate()}
        testId="factory-check-now"
      >
        <RefreshCw />
      </IconAction>
      {f.mode === "dark_factory" && f.scout && (
        <IconAction
          label="Run scout now"
          hint={
            <>
              <span className="font-medium">Run scout now.</span>{" "}
              {blocked ??
                "Start a scout round without waiting for the schedule or for the queue to run low."}
            </>
          }
          disabled={scout.isPending || blocked !== null}
          onClick={() => scout.mutate()}
          testId="factory-run-scout"
        >
          <Radar />
        </IconAction>
      )}
    </>
  );
}

/**
 * Opens the Factory view (`/projects/$projectId/factory/view`): the full-screen live view of the
 * factory. Only offered for projects in a factory mode.
 */
export function OpenFactoryViewButton({ projectId }: { projectId: string }) {
  return (
    <Button size="sm" variant="ghost" asChild>
      <Link
        to="/projects/$projectId/factory/view"
        params={{ projectId }}
        data-testid="open-factory-view"
      >
        <MonitorPlay /> Factory view
      </Link>
    </Button>
  );
}
