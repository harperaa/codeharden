import { isFactoryMode, type Project } from "@codeden/contracts";
import { cn } from "cn";
import { Check } from "lucide-react";
import { MODE_LABEL } from "@/components/factory/meta";
import { useSnapshotData } from "@/lib/queries";
import { pickedOf, usePicked } from "../model/picked-factory";
import { FactorySettings } from "./factory-settings";

const noProjects: Project[] = [];

/** Every factory project, and the settings of the one that is chosen. */
export function Factories({
  all,
  onAll,
  only,
}: {
  all: boolean;
  onAll: (all: boolean) => void;
  /** The one the Den shows: then the settings are its own, and there is nothing to choose. */
  only: string | null;
}) {
  const projects = useSnapshotData((s) => s.projects, noProjects).filter((p) =>
    isFactoryMode(p.autonomyMode),
  );
  const picked = pickedOf(projects, usePicked());
  const shown = projects.find((p) => p.id === only);
  const project = shown ?? picked;
  if (!project) return null;
  const isChoice = projects.length > 1 && !all && !shown;
  return (
    <section aria-label="Factories" className="space-y-7">
      {isChoice && (
        <fieldset>
          <legend className="text-sm font-medium">Factories</legend>
          <p className="mb-2 text-xs text-muted-foreground">
            The Den is about all of them. Choose one to see its settings.
          </p>
          <div className="space-y-1">
            {projects.map((p) => (
              <label
                key={p.id}
                className={cn(
                  "flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-1.5 hover:bg-muted/60 has-focus-visible:ring-2 has-focus-visible:ring-ring",
                  p === project && "bg-muted",
                )}
              >
                <input
                  type="radio"
                  name="den-factory"
                  value={p.id}
                  checked={p === project}
                  onChange={() =>
                    usePicked.setState({ projectId: p.id, among: projects.map(({ id }) => id) })
                  }
                  className="sr-only"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">{stateOf(p)}</span>
                </span>
                {p === project && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="space-y-4">
        <div className="border-t border-border pt-5">
          <h2 className="truncate text-base font-semibold" data-testid="den-factory-name">
            {project.name}
          </h2>
          <p className="text-xs text-muted-foreground">
            {all
              ? "All settings of this factory"
              : `${stateOf(project)}. These settings are only for it.`}
          </p>
        </div>
        <FactorySettings key={project.id} project={project} all={all} onAll={onAll} />
      </div>
    </section>
  );
}

const stateOf = ({ autonomyMode, killSwitch }: Project): string =>
  `${MODE_LABEL[autonomyMode]}${killSwitch ? " · Stopped" : ""}`;
