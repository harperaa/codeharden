import {
  type AutonomyMode,
  isFactoryMode,
  type Project,
  ROOT_VISION_FILE,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { OutdatedNote } from "@/components/common/unsaved";
import { CheckRemoteButton } from "@/components/github/remote-check";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { useAskedMode } from "@/lib/asked-mode";
import { factoryKeys, modeErrorText, useFactoryStatus, useVision } from "@/lib/factory";
import { cn } from "@/lib/utils";
import { useUnsaved } from "@/stores/unsaved";
import { hasBudget, LimitsEditor, tuningDraft } from "./limits-editor";
import { MODE_LABEL, MODES } from "./meta";

export function ExperimentalBadge({ className }: { className?: string }) {
  return (
    <span className={cn("text-xs font-normal text-muted-foreground", className)}>Experimental</span>
  );
}

function Requirement({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-xs" data-ok={ok}>
      <span
        className={cn(
          "mt-px flex size-4 shrink-0 items-center justify-center rounded-full",
          ok ? "bg-status-done/15 text-status-done" : "bg-status-failed/12 text-status-failed",
        )}
      >
        {ok ? <Check className="size-3" /> : <X className="size-3" />}
      </span>
      <span className="min-w-0">{children}</span>
    </li>
  );
}

/** GitHub is worth having, and nothing waits for it. */
function GithubAdvice({ projectId }: { projectId: string }) {
  return (
    <div className="mt-2 space-y-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
      <p>
        <span className="text-foreground">GitHub is recommended, not needed.</span> It keeps a copy
        off this computer, and others can join in. Without it CodeDen keeps the issues and pull
        requests here and merges into your local branch. You can connect it at any time: ask CodeDen
        in the chat, or add a GitHub remote yourself.
      </p>
      <CheckRemoteButton projectId={projectId} layout="inline" label="Look for a GitHub remote" />
    </div>
  );
}

/**
 * Pick a project's autonomy mode (§10.1). The software and dark factory are experimental and need
 * git, a vision file and limits with a daily budget; the dialog shows what is
 * missing and edits the limits in place. Closing it any other way than Cancel or Save keeps what
 * was changed for the next time.
 */
export function AutonomyDialog({
  project,
  open,
  onOpenChange,
  initialMode,
}: {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: AutonomyMode;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const vision = useVision(project.id);
  const [mode, setMode] = useState<AutonomyMode>(initialMode ?? project.autonomyMode);
  // Nothing leaves this computer and a merge can be undone, so a new factory here merges by itself
  // unless the person turns that off before they switch it on.
  const isNewHere = project.kind === "local" && !isFactoryMode(project.autonomyMode);
  const suggested = useMemo(
    () => (isNewHere ? { ...project.factoryLimits, autoMerge: true } : project.factoryLimits),
    [isNewHere, project.factoryLimits],
  );
  const limitsEdit = useUnsaved(`factory-limits:${project.id}`, suggested);
  const limits = limitsEdit.value;
  // The loop's merge-check tuning (saved with the limits).
  const status = useFactoryStatus(project.id, open);
  const savedTuning = status.data?.tuning;
  const tuningEdit = useUnsaved(
    `factory-tuning:${project.id}`,
    useMemo(() => (savedTuning ? tuningDraft(savedTuning) : undefined), [savedTuning]),
  );
  const tuning = savedTuning && tuningEdit.value;
  const dirty = limitsEdit.dirty || tuningEdit.dirty;
  /** Bumped when the changes are dropped: some fields hold their own text. */
  const [fresh, setFresh] = useState(0);
  const discard = () => {
    limitsEdit.drop();
    tuningEdit.drop();
    setFresh((n) => n + 1);
  };
  useEffect(() => {
    if (open) setMode(initialMode ?? project.autonomyMode);
  }, [open, initialMode, project.autonomyMode]);

  const asked = useAskedMode(project.id);
  const factory = isFactoryMode(mode);
  const git = project.kind === "github" || project.isGitRepo;
  const visionOk = vision.data?.exists ?? false;
  const budgetOk = hasBudget(limits);
  const ready = !factory || (git && visionOk && budgetOk);
  const same = mode === project.autonomyMode;

  const save = useMutation({
    mutationFn: () =>
      client.factory.setMode(project.id, {
        mode,
        ...(factory ? { limits, ...(tuning ? { tuning } : {}) } : {}),
      }),
    onSuccess: (res) => {
      toast.success(
        same ? "Settings saved" : `${project.name} switched to ${MODE_LABEL[res.mode]}`,
      );
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
      onOpenChange(false);
      if (factory) discard();
    },
    onError: (e) => toast.error("Couldn't change the mode", { description: modeErrorText(e) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Project mode</DialogTitle>
          <DialogDescription>
            How much {project.name} runs on its own. Protected areas always come back to you.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-4 min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-1">
          <div className="grid gap-2 sm:grid-cols-2" data-testid="autonomy-modes">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                onClick={() => setMode(m.id)}
                className={cn(
                  "flex flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/40",
                  mode === m.id && "border-primary/60 bg-primary/[0.05] ring-1 ring-primary/30",
                )}
              >
                <span className="flex items-center gap-2 text-[13px] font-medium">
                  {m.label}
                  {m.experimental && <ExperimentalBadge />}
                  {project.autonomyMode === m.id && (
                    <span className="ml-auto text-3xs font-normal text-muted-foreground">
                      Current
                    </span>
                  )}
                </span>
                <span className="text-2xs leading-snug text-muted-foreground">{m.summary}</span>
              </button>
            ))}
          </div>
          {factory && (
            <section>
              <h3 className="text-[13px] font-semibold">Before it can run</h3>
              <ul
                className="mt-2 grid gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5"
                data-testid="mode-requirements"
              >
                <Requirement ok={git}>
                  Git{" "}
                  <span className="text-muted-foreground">
                    {project.kind === "github"
                      ? `(${project.github.owner}/${project.github.repo} on GitHub)`
                      : git
                        ? "(a repository on this computer)"
                        : "(this folder isn't a git repository yet)"}
                  </span>
                  {!git && (
                    <CheckRemoteButton projectId={project.id} layout="inline" className="mt-1.5" />
                  )}
                </Requirement>
                <Requirement ok={visionOk}>
                  A vision file{" "}
                  <code className="font-mono text-3xs text-muted-foreground">
                    {project.visionPath}
                  </code>
                  {!visionOk && (
                    <>
                      {" "}
                      <span className="text-muted-foreground">
                        (or <code className="font-mono text-3xs">{ROOT_VISION_FILE}</code> at the
                        root)
                      </span>{" "}
                      <Link
                        to="/projects/$projectId/vision"
                        params={{ projectId: project.id }}
                        className="link"
                      >
                        Write the vision →
                      </Link>
                    </>
                  )}
                </Requirement>
                <Requirement ok={budgetOk}>
                  A daily budget <span className="text-muted-foreground">(below)</span>
                </Requirement>
              </ul>
              {project.kind === "local" && git && <GithubAdvice projectId={project.id} />}
            </section>
          )}
          {factory && (limitsEdit.outdated || tuningEdit.outdated) && (
            <OutdatedNote
              what="The factory settings"
              onDiscard={discard}
              className="rounded-lg px-3"
            />
          )}
          {factory && (
            <LimitsEditor
              key={fresh}
              limits={limits}
              onChange={limitsEdit.set}
              tuning={tuning}
              onTuningChange={tuningEdit.set}
              githubLogin={status.data?.githubLogin ?? null}
              dark={mode === "dark_factory"}
              local={project.kind === "local"}
              projectId={project.id}
            />
          )}
          {!factory && isFactoryMode(project.autonomyMode) && (
            <p className="text-2xs text-muted-foreground">
              Leaving the {MODE_LABEL[project.autonomyMode].toLowerCase()} stops the factory loop;
              its open pull requests stay open for you.
            </p>
          )}
        </div>
        <DialogFooter className="items-center">
          {factory && dirty && (
            <span className="mr-auto text-xs text-muted-foreground" role="status">
              You have unsaved changes
            </span>
          )}
          <Button
            variant="ghost"
            onClick={() => {
              discard();
              onOpenChange(false);
            }}
          >
            {factory && dirty ? "Discard changes" : "Cancel"}
          </Button>
          <Button
            data-asked={asked === mode || undefined}
            disabled={!ready || save.isPending || (same && !factory)}
            onClick={() => save.mutate()}
          >
            {same ? "Save settings" : `Switch to ${MODE_LABEL[mode]}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
