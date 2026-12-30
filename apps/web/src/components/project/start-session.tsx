import type { AutonomyLevel, Project } from "@codeden/contracts";
import { KeyRound, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Composer } from "@/components/composer/composer";
import { DraftOptions } from "@/components/composer/draft-options";
import { useEnabledProviders } from "@/components/composer/model-picker/use-model-settings";
import { useProjectProviders } from "@/components/composer/model-picker/use-project-models";
import { ProjectConfigProblems } from "@/components/composer/project-config-problems";
import { ConflictCard } from "@/components/project/conflict-card";
import { useStartDraft } from "@/components/project/use-start-draft";
import { Button } from "@/components/ui/button";
import { resolveDraftChoice } from "@/lib/new-session";
import { useProjectChecks, useSnapshotData } from "@/lib/queries";
import { getDraft, newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { getNewSessionDraft, useNewSessionStore } from "@/stores/new-session";

/** Openings for a task; each adds its text to the draft to finish in your own words. */
const STARTERS = [
  { label: "Plan a change", text: "Plan the following change before editing any files. " },
  {
    label: "Fix a failing test",
    text: "Find the cause of this failing test, fix it and verify the result. ",
  },
  {
    label: "Review recent changes",
    text: "Review the latest changes for regressions and missing tests. ",
  },
];

const column = "mx-auto w-full max-w-[46rem] px-3 pb-2 sm:px-6";

/**
 * Starts a session in a project (§13): the session composer over the project's draft, with what
 * can stand in the way of starting above it. Nothing exists until the first send.
 */
export function StartSession({ project }: { project: Project }) {
  const projectId = project.id;
  // Providers turned off in Settings → Providers are never the default.
  const runnerProviders = useEnabledProviders(useSnapshotData((s) => s.runner.providers, []));
  // The project's own model lists, so its default and its config's models resolve (#643).
  const { providers } = useProjectProviders(projectId, runnerProviders);
  const defaultAutonomy = useSnapshotData<AutonomyLevel>(
    (s) => s.settings.autonomy.default,
    "auto",
  );
  // Settings → Providers → Coding agents: provider, model and effort.
  const agent = useSnapshotData((s) => s.settings.providers.agent, null);
  const draft = useNewSessionStore((s) => getNewSessionDraft(s, projectId));
  const { setChoice, setWorkKey } = useNewSessionStore.getState();
  const workKey = draft.workKey.trim();
  const resolved = useMemo(
    () => resolveDraftChoice(draft.choice, { providers, project, agent, defaultAutonomy }),
    [draft.choice, providers, project, agent, defaultAutonomy],
  );
  const policy = useSnapshotData((s) => s.settings.worktrees, null);
  const canSubscribe =
    policy?.boxDeviceLogin &&
    resolved.provider?.capabilities.boxLogin === "device" &&
    (policy.remoteOnly === "off" ? project.execution.backend : policy.remoteOnly) === "upstash-box";
  const [subscription, setSubscription] = useState(false);
  const start = useStartDraft(projectId, resolved, draft.workKey, !!canSubscribe && subscription);
  const { checks, problems } = useProjectChecks(projectId);
  const key = newSessionDraftKey(projectId);
  const empty = useComposerStore((s) => getDraft(s, key).text.trim() === "");

  return (
    <div className="flex shrink-0 flex-col">
      {start.conflict && (
        <div className={column}>
          <ConflictCard
            conflict={start.conflict}
            decideWith={start.decide}
            onResolved={start.onConflictResolved}
            startBlocked={start.startBlocked}
            replace
          />
        </div>
      )}
      {problems.length > 0 && (
        <div className={column}>
          <ProjectConfigProblems problems={problems} />
        </div>
      )}
      {canSubscribe && (
        <label className={`${column} flex items-start gap-2 text-xs`}>
          <input
            type="checkbox"
            className="mt-0.5"
            checked={subscription}
            onChange={(e) => setSubscription(e.target.checked)}
          />
          <span>
            <strong>Use my subscription</strong>
            <span className="block text-muted-foreground">
              {subscription
                ? "Sign in on the Box. This task will never fall back to API billing."
                : "Server credentials may incur API charges. Without a key, CodeDen asks you to sign in."}{" "}
              Box charges are separate.
            </span>
          </span>
        </label>
      )}
      <Composer
        draftKey={key}
        source={{ kind: "project", projectId, provider: resolved.provider?.id ?? null }}
        placeholder="Describe the task. @ mentions a file, / runs a command or skill."
        options={
          <DraftOptions
            // The runner's lists: the picker swaps in the project's own itself.
            providers={runnerProviders}
            choice={draft.choice}
            resolved={resolved}
            checks={checks}
            projectId={projectId}
            projectPath={project.path}
            onChange={(choice) => setChoice(projectId, choice)}
          />
        }
        sending={start.sending}
        onSend={(input) => start.send(input)}
      />
      <div className="mx-auto w-full max-w-[46rem] space-y-1 px-5 text-[13px] text-muted-foreground sm:px-8">
        {workKey && (
          <p className="flex items-center gap-1.5 text-xs">
            <KeyRound className="size-3 shrink-0" aria-hidden />
            <span title="Sessions with the same work key are flagged as duplicates">Work key</span>
            <code className="truncate font-mono text-foreground" data-testid="work-key-chip">
              {workKey}
            </code>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Clear the work key"
              title="Clear the work key"
              onClick={() => setWorkKey(projectId, "")}
            >
              <X />
            </Button>
          </p>
        )}
        <p className="text-xs">
          {resolved.workspace === "repo_root"
            ? "This folder isn't a git repository, so the agent changes your files directly."
            : "The agent gets its own worktree and branch, so your files stay as they are."}
        </p>
        {empty && (
          <div className="flex flex-wrap gap-x-5 pt-2">
            {STARTERS.map(({ label, text }) => (
              <button
                type="button"
                key={label}
                className="rounded-sm py-1 underline decoration-border underline-offset-4 transition-colors outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10"
                onClick={() => {
                  const store = useComposerStore.getState();
                  store.setText(key, text);
                  store.focus();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
