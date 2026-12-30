import { type FactoryLimits, FactoryTuning, type Project } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { DailyBudgetRow } from "@/components/factory/budget-fields";
import {
  AgentsAtOnceRow,
  AutoMergeRow,
  hasBudget,
  LimitsEditor,
  type TuningDraft,
  tuningDraft,
} from "@/components/factory/limits-editor";
import { ProjectMode } from "@/components/factory/project-mode";
import { backlogHelp } from "@/components/factory/scout-tuning";
import { FactoryGroup, SwitchRow } from "@/components/factory/settings-rows";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { factoryKeys, modeErrorText, useFactoryStatus } from "@/lib/factory";

/** How many waiting issues a scout switched on again looks for more at. */
const BACKLOG = FactoryTuning.parse({}).minBacklog;

/**
 * What was changed and not saved yet, by project. It outlives the panel, which closes with any
 * press beside it: nothing a person set is lost before they press Save or Undo.
 */
const useDrafts = create<Record<string, { limits: FactoryLimits; tuning: TuningDraft } | null>>()(
  () => ({}),
);

/**
 * One factory's settings in the Den's panel: the few that matter first, all of them one step
 * further, in the same forms as the project's own page. Everything is saved together, as there.
 */
export function FactorySettings({
  project,
  all,
  onAll,
}: {
  project: Project;
  /** Everything there is to set, instead of the basics. */
  all: boolean;
  onAll: (all: boolean) => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const status = useFactoryStatus(project.id);
  const saved = status.data?.tuning;
  /** Null while it shows what the server has. */
  const draft = useDrafts((s) => s[project.id]) ?? null;
  const setDraft = (next: typeof draft) => useDrafts.setState({ [project.id]: next });
  const save = useMutation({
    mutationFn: () => client.factory.setMode(project.id, { mode: project.autonomyMode, ...draft }),
    onSuccess: () => {
      setDraft(null);
      toast.success(`${project.name} saved`);
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e) => toast.error("Couldn't save the settings", { description: modeErrorText(e) }),
  });

  if (!saved) return <Skeleton className="h-64 w-full rounded-lg" />;
  const { limits, tuning } = draft ?? {
    limits: project.factoryLimits,
    tuning: tuningDraft(saved),
  };
  const setLimits = (next: FactoryLimits) => setDraft({ limits: next, tuning });
  const setTuning = (next: TuningDraft) => setDraft({ limits, tuning: next });
  const dark = project.autonomyMode === "dark_factory";

  return (
    <div className="space-y-5" data-testid="den-factory-settings">
      {!all && (
        <>
          <ProjectMode project={project} />
          <FactoryGroup title="Basics">
            <DailyBudgetRow limits={limits} onChange={setLimits} />
            <AgentsAtOnceRow limits={limits} onChange={setLimits} />
            <AutoMergeRow limits={limits} onChange={setLimits} />
            {dark && (
              <SwitchRow
                label="Look for work by itself"
                help={
                  tuning.minBacklog > 0
                    ? "The scout looks for improvements when the queue runs low."
                    : "Off: the scout only looks when you ask it to."
                }
                hint={backlogHelp(tuning.minBacklog)}
                checked={tuning.minBacklog > 0}
                onChange={(on) => setTuning({ ...tuning, minBacklog: on ? BACKLOG : 0 })}
              />
            )}
          </FactoryGroup>
        </>
      )}
      <button
        type="button"
        onClick={() => onAll(!all)}
        aria-expanded={all}
        className="flex min-h-10 w-full items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        {all ? <ChevronLeft className="size-4" /> : null}
        {all ? "Back" : "All settings"}
        {all ? null : <ChevronRight className="ml-auto size-4" />}
      </button>
      {all && (
        <LimitsEditor
          limits={limits}
          onChange={setLimits}
          tuning={tuning}
          onTuningChange={setTuning}
          githubLogin={status.data?.githubLogin ?? null}
          dark={dark}
          projectId={project.id}
        />
      )}
      {!all && (
        <div className="divide-y divide-border border-y border-border">
          <PageLink>
            <Link to="/projects/$projectId/vision" params={{ projectId: project.id }}>
              <span className="block font-medium">Vision</span>
              <span className="block text-xs text-muted-foreground">
                What its agents work towards
              </span>
            </Link>
          </PageLink>
          <PageLink>
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              search={{ tab: "factory" }}
            >
              <span className="block font-medium">Its page in the full app</span>
              <span className="block text-xs text-muted-foreground">
                Every issue, pull request and result
              </span>
            </Link>
          </PageLink>
        </div>
      )}
      {draft && (
        <div className="sticky bottom-0 -mx-5 flex items-center justify-end gap-2 border-t border-border bg-popover px-5 py-3">
          <Button variant="ghost" onClick={() => setDraft(null)} disabled={save.isPending}>
            Undo
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !hasBudget(limits)}>
            {hasBudget(limits) ? "Save" : "Set a daily budget first"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A row that leaves for a page of the full app. */
function PageLink({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-sm hover:bg-muted/40 [&>a]:min-w-0 [&>a]:flex-1 [&>a]:py-2.5">
      {children}
      <ArrowUpRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </div>
  );
}
