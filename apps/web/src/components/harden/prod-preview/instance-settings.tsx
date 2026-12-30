import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { SettingRow, SettingsSection } from "@/components/settings/settings-ui";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { prodPreviewKey } from "./use-prod-preview";

/**
 * Settings, inside an app that is itself a prod preview: each project's automatic work from
 * GitHub (polling, and the project manager's wakes), off until a person turns it on here.
 * Shows nothing in an ordinary app (`docs/codeharden-prod-preview.md`, "How it stays apart").
 */
export function ProdPreviewInstanceSettings() {
  const client = useClient();
  const queryClient = useQueryClient();
  const key = [...prodPreviewKey, "instance"] as const;
  const view = useQuery({ queryKey: key, queryFn: () => client.prodPreview.instance() });
  const save = useMutation({
    mutationFn: ({ projectId, automatic }: { projectId: string; automatic: boolean }) =>
      client.prodPreview.setProjectAutomatic(projectId, automatic),
    onSuccess: (next) => queryClient.setQueryData(key, next),
    onError: (error: Error) => toast.error("Not saved", { description: error.message }),
  });
  if (!view.data?.preview) return null;
  const { projects, remote } = view.data;
  return (
    <div data-testid="prod-preview-instance">
      <SettingsSection
        title="This prod preview"
        description="This app is a prod preview. Its projects don't poll GitHub and their project managers aren't woken, so it can't act on the same issues and pull requests as the app you copied. Turn a project on here only when you want this preview to do that work."
      >
        {projects.length === 0 && (
          <p className="px-4 py-3 text-xs text-muted-foreground">No projects in this preview.</p>
        )}
        {projects.map((p) => (
          <SettingRow
            key={p.projectId}
            label={p.name}
            help="Automatic work from GitHub: polling issues and pull requests, and waking the project manager."
          >
            <Switch
              size="sm"
              aria-label={`Automatic work from GitHub for ${p.name}`}
              data-testid={`prod-preview-automatic-${p.projectId}`}
              checked={p.automatic}
              disabled={remote || save.isPending}
              onCheckedChange={(automatic) => save.mutate({ projectId: p.projectId, automatic })}
            />
          </SettingRow>
        ))}
      </SettingsSection>
    </div>
  );
}
