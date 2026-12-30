import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { AutomationsPanel } from "@/components/automations/automations-panel";
import { ExportAllButton } from "@/components/automations/export-menu";
import { ImportDialog } from "@/components/automations/import-dialog";
import { RunsTable } from "@/components/automations/runs-table";
import { TemplatesGallery } from "@/components/automations/templates-gallery";
import { SectionHeading } from "@/components/common/bits";
import { Segmented } from "@/components/common/segmented";
import { NextRuns } from "@/components/project/next-runs";
import { ProjectHeader, SectionBar } from "@/components/project/project-header";
import { Button } from "@/components/ui/button";
import { useAutomations } from "@/lib/automations";
import { useProject } from "@/lib/queries";

export type AutomationsTab = "automations" | "runs" | "templates";

const TABS: { id: AutomationsTab; label: string }[] = [
  { id: "automations", label: "All" },
  { id: "runs", label: "Runs" },
  { id: "templates", label: "Templates" },
];

/** A project's automations (§10): the list with switches, runs history and templates. */
export function AutomationsPage({ projectId, tab }: { projectId: string; tab: AutomationsTab }) {
  const project = useProject(projectId);
  const navigate = useNavigate();
  const { data } = useAutomations(projectId);
  if (!project) return null;
  const total = data?.automations.length ?? 0;
  const go = (t: AutomationsTab) =>
    void navigate({
      to: "/projects/$projectId/automations",
      params: { projectId },
      search: t === "automations" ? {} : { tab: t },
      replace: true,
    });

  return (
    <>
      <ProjectHeader project={project} section="automations" />
      <SectionBar
        actions={
          <>
            <ExportAllButton projectId={projectId} />
            <ImportDialog projectId={projectId} />
            <Button size="sm" variant="outline" asChild>
              <Link to="/projects/$projectId/automations/new" params={{ projectId }}>
                <Plus /> New automation
              </Link>
            </Button>
          </>
        }
      >
        <Segmented
          label="Automations view"
          value={tab}
          onChange={go}
          segments={TABS.map((t) =>
            t.id === "automations" && total > 0 ? { ...t, count: total } : t,
          )}
        />
      </SectionBar>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="w-full max-w-7xl px-4 pt-2 pb-8 sm:px-6">
          {tab === "templates" ? (
            <TemplatesGallery projectId={projectId} />
          ) : tab === "runs" ? (
            <RunsTable projectId={projectId} />
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
              <AutomationsPanel projectId={projectId} />
              <aside>
                <SectionHeading>Coming up</SectionHeading>
                <NextRuns projectId={projectId} />
              </aside>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
