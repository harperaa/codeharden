import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useClient } from "@/lib/api";

const OFF_HINT =
  "Verify every pull request opened outside the factory in this project: CI, tests, an independent review and fix rounds. Off by default.";

/**
 * The PM strip's "Verification mode" switch (`docs/codeharden-verification-mode.md`). Only a
 * person changes it, on the computer running the app; no agent tool reaches it. Disabled, with
 * the reason, while the project isn't a software or dark factory.
 */
export function VerificationModeSwitch({ projectId }: { projectId: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const key = ["harden-verification-mode", projectId];
  const view = useQuery({
    queryKey: key,
    queryFn: () => client.dashboard.verificationMode(projectId),
    retry: false,
  });
  const turn = useMutation({
    mutationFn: (on: boolean) => client.dashboard.setVerificationMode(projectId, on),
    onSuccess: (next) => queryClient.setQueryData(key, next),
    onError: (error: Error) => {
      toast.error("Verification mode not changed", { description: error.message });
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const data = view.data;
  if (!data) return null;
  const blocked = data.blocked;
  const note = blocked ?? (data.mode && data.record ? data.record : null);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex items-center gap-2"
          tabIndex={blocked ? 0 : undefined}
          data-testid="verification-mode"
        >
          <Switch
            size="sm"
            aria-label="Verification mode"
            data-testid="verification-mode-switch"
            checked={data.mode}
            disabled={turn.isPending || blocked !== null}
            onCheckedChange={(on) => turn.mutate(on)}
          />
          <span className="font-medium text-foreground/80">Verification mode</span>
          {note && (
            <span
              className="max-w-64 truncate text-muted-foreground"
              data-testid="verification-mode-note"
            >
              {note}
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 text-left leading-snug">
        {blocked ?? OFF_HINT}
      </TooltipContent>
    </Tooltip>
  );
}
