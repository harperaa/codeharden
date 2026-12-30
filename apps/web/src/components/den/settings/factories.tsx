import { isFactoryMode, type Project } from "@codeden/contracts";
import { cn } from "cn";
import { MODE_LABEL } from "@/components/factory/meta";
import { useSnapshotData } from "@/lib/queries";
import { usePicked } from "../model/picked-factory";
import { FactorySettings } from "./factory-settings";

const noProjects: Project[] = [];

/** Every factory project, and the settings of the one that is chosen. */
export function Factories({ all, onAll }: { all: boolean; onAll: (all: boolean) => void }) {
  const projects = useSnapshotData((s) => s.projects, noProjects).filter((p) =>
    isFactoryMode(p.autonomyMode),
  );
  const picked = usePicked((s) => s.projectId);
  const project = projects.find((p) => p.id === picked) ?? projects[0];
  if (!project) return null;
  return (
    <section aria-label="Factories" className="space-y-3">
      <h2 className="text-sm font-medium">
        {projects.length > 1 && !all ? "Factories" : project.name}
      </h2>
      {projects.length > 1 && !all && (
        <div className="space-y-1">
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={p === project}
              onClick={() => usePicked.setState({ projectId: p.id })}
              className={cn(
                "flex min-h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm hover:bg-muted/60",
                p === project && "bg-muted font-medium",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                {p.killSwitch ? "Stopped" : MODE_LABEL[p.autonomyMode]}
              </span>
            </button>
          ))}
        </div>
      )}
      <FactorySettings key={project.id} project={project} all={all} onAll={onAll} />
    </section>
  );
}
