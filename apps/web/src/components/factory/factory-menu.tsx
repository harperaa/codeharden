import type { FactoryStatus } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CircleHelp,
  MoreHorizontal,
  Newspaper,
  Radar,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { useFactoryGuideStore } from "@/stores/factory-guide";
import { useFactoryRuns } from "./factory-actions";

function Item({
  icon,
  label,
  hint,
  testId,
  ...props
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  testId?: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem className="items-start gap-3 py-1.5" data-testid={testId} {...props}>
      <span className="mt-0.5 [&_svg]:size-4">{icon}</span>
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-xs leading-snug text-muted-foreground">{hint}</span>}
      </span>
    </DropdownMenuItem>
  );
}

/** The factory's less frequent actions, each with what it does. */
export function FactoryMenu({
  f,
  stopped,
  onSettings,
}: {
  f: FactoryStatus;
  stopped: boolean;
  /** Opens the factory's settings, where the page has them. */
  onSettings?: () => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const showGuide = useFactoryGuideStore((s) => s.show);
  const { check, scout, scoutBlocked } = useFactoryRuns(f);
  const digest = useMutation({
    mutationFn: () => client.factory.digest(f.projectId),
    onSuccess: (d) => {
      toast.success("Digest ready in your inbox", {
        description: `${d.shipped.length} shipped, ${d.rejected.length} rejected, ${d.waiting.length} waiting`,
      });
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e: Error) => toast.error("Couldn't write the digest", { description: e.message }),
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          className="text-muted-foreground"
          aria-label="More factory actions"
          data-testid="factory-menu"
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <Item
          icon={<RefreshCw />}
          label="Check now"
          hint={
            stopped
              ? "The kill switch is on: the factory doesn't run."
              : "Move work along and start free agents without waiting for the next check."
          }
          disabled={check.isPending || stopped}
          onSelect={() => check.mutate()}
          testId="factory-check-now"
        />
        {f.mode === "dark_factory" && f.scout && (
          <Item
            icon={<Radar />}
            label="Run scout now"
            hint={scoutBlocked ?? "Look for improvements without waiting for the schedule."}
            disabled={scout.isPending || scoutBlocked !== null}
            onSelect={() => scout.mutate()}
            testId="factory-run-scout"
          />
        )}
        <Item
          icon={<Newspaper />}
          label="Write today's digest"
          hint="What shipped, what was rejected and what waits on you, to your inbox."
          disabled={digest.isPending}
          onSelect={() => digest.mutate()}
        />
        <DropdownMenuSeparator />
        {onSettings && (
          <Item icon={<SlidersHorizontal />} label="Factory settings" onSelect={onSettings} />
        )}
        <Item
          icon={<CircleHelp />}
          label="How it works"
          onSelect={() => showGuide()}
          testId="factory-guide-open"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
