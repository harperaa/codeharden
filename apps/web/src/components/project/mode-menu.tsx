import type { AutonomyMode, Project } from "@codeden/contracts";
import { Check, ChevronDown, Factory, Hand, Moon, Users } from "lucide-react";
import { useState } from "react";
import { AutonomyDialog } from "@/components/factory/autonomy-dialog";
import { MODE_LABEL, MODES } from "@/components/factory/meta";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const icons = { manual: Hand, assisted: Users, software_factory: Factory, dark_factory: Moon };

/**
 * How much the project does by itself (§10.1), from the project's header. Choosing a mode opens
 * its requirements and confirmation: only a saved change is active.
 */
export function ProjectModeMenu({ project }: { project: Project }) {
  const [preview, setPreview] = useState<AutonomyMode | null>(null);
  const Icon = icons[project.autonomyMode];
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label={`Project mode: ${MODE_LABEL[project.autonomyMode]}`}
            data-testid="project-mode-menu"
          >
            <Icon />
            <span className="hidden @[40rem]:inline">{MODE_LABEL[project.autonomyMode]}</span>
            <ChevronDown className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-88">
          <DropdownMenuLabel>How this project works</DropdownMenuLabel>
          {MODES.map((mode) => {
            const ModeIcon = icons[mode.id];
            const active = mode.id === project.autonomyMode;
            return (
              <DropdownMenuItem
                key={mode.id}
                onSelect={() => setPreview(mode.id)}
                className="items-start gap-3 py-2"
              >
                <ModeIcon className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2 font-medium">
                    {mode.label}
                    {mode.experimental && (
                      <span className="text-xs font-normal text-muted-foreground">
                        Experimental
                      </span>
                    )}
                  </span>
                  <span className="block text-xs leading-snug text-muted-foreground">
                    {mode.summary}
                  </span>
                </span>
                {active && <Check className="mt-0.5 text-primary" aria-label="Current mode" />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {preview && (
        <AutonomyDialog
          project={project}
          open
          initialMode={preview}
          onOpenChange={(open) => {
            if (!open) setPreview(null);
          }}
        />
      )}
    </>
  );
}
