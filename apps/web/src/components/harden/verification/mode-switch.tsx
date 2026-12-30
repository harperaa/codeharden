import { isFactoryMode } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useClient } from "@/lib/api";
import { useProject } from "@/lib/queries";

const OFF_HINT =
  "Verify every pull request opened outside the factory in this project: CI, tests, an independent review and fix rounds. Releases and upstream syncs are followed too. On by default in a factory; your choice is kept.";
/** The short note beside the switch where it can't apply; the full reason is the tooltip. */
const NOT_A_FACTORY_NOTE = "Only in software or dark factory mode";
const NOT_ON_GITHUB_NOTE = "Only in projects on GitHub";
const STORED_ON_HINT =
  "It is still switched on in this project's settings: switch it to turn that off.";

/**
 * The PM strip's "Verification mode" switch (`docs/codeharden-verification-mode.md`). Only a
 * person changes it, on the computer running the app; no agent tool reaches it. While the project
 * isn't a software or dark factory on GitHub it shows its effective state (off) with a short note. It can't
 * be turned on then (the server refuses too), but a setting stored on stays clickable, to turn
 * it off: the UI never leaves a setting it can't change.
 */
export function VerificationModeSwitch({ projectId }: { projectId: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  // The project's autonomy and kind are part of the key: when it enters or leaves a factory mode, or
  // moves to GitHub (from the live snapshot), the switch asks the server again instead of showing a
  // stale "blocked".
  const project = useProject(projectId);
  const autonomy = project?.autonomyMode ?? null;
  const key = ["harden-verification-mode", projectId, autonomy, project?.kind ?? null];
  const view = useQuery({
    queryKey: key,
    queryFn: () => client.dashboard.verificationMode(projectId),
    retry: false,
  });
  const turn = useMutation({
    mutationFn: (on: boolean) => client.dashboard.setVerificationMode(projectId, on),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      // Every autonomy's entry of this project is stale now, not only the current one.
      void queryClient.invalidateQueries({ queryKey: ["harden-verification-mode", projectId] });
    },
    onError: (error: Error) => {
      toast.error("Verification mode not changed", { description: error.message });
      void queryClient.invalidateQueries({ queryKey: ["harden-verification-mode", projectId] });
    },
  });
  const data = view.data;
  if (!data) return null;
  const blocked = data.blocked;
  // Outside a factory the stored "on" isn't in effect: show off, and let a click clear it.
  const storedOnBlocked = blocked !== null && data.mode;
  const localFactory = project?.kind === "local" && isFactoryMode(project.autonomyMode);
  const blockedNote = localFactory ? NOT_ON_GITHUB_NOTE : NOT_A_FACTORY_NOTE;
  const note = blocked ? blockedNote : data.mode && data.record ? data.record : null;
  const tip = blocked ? (storedOnBlocked ? `${blocked} ${STORED_ON_HINT}` : blocked) : OFF_HINT;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex min-w-0 items-center gap-2"
          tabIndex={blocked && !storedOnBlocked ? 0 : undefined}
          title={blocked ? tip : undefined}
          data-testid="verification-mode"
        >
          <Switch
            size="sm"
            aria-label="Verification mode"
            aria-description={blocked ? tip : undefined}
            data-testid="verification-mode-switch"
            checked={blocked ? false : data.mode}
            disabled={turn.isPending || (blocked !== null && !storedOnBlocked)}
            onCheckedChange={(on) => turn.mutate(storedOnBlocked ? false : on)}
          />
          <span className="shrink-0 font-medium text-foreground/80">Verification mode</span>
          {note && (
            <span
              className="min-w-0 max-w-64 whitespace-normal break-words text-muted-foreground leading-snug"
              data-testid="verification-mode-note"
            >
              {note}
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 text-left leading-snug">{tip}</TooltipContent>
    </Tooltip>
  );
}
