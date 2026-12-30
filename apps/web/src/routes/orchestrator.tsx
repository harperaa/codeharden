import { Bot, GitPullRequest, ListChecks, ShieldAlert, Sparkles } from "lucide-react";
import { RoleChat } from "@/components/orchestration/role-chat";
import { SuggestionGrid } from "@/components/orchestration/suggestion-grid";

const suggestions = [
  { icon: Sparkles, text: "What's going on across my projects?" },
  { icon: ListChecks, text: "Triage the open issues in my main project" },
  { icon: ShieldAlert, text: "Run a security audit across all projects" },
  { icon: GitPullRequest, text: "Which pull requests are waiting on me?" },
];

/** The orchestrator chat (§8.1): one conversation about everything, across projects. */
export function OrchestratorPage() {
  return (
    <RoleChat
      kind="orchestrator"
      projectId={null}
      empty={(draftKey) => (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
          <Bot className="mb-4 size-8 text-primary" aria-hidden />
          <h2 className="text-2xl font-semibold tracking-tight">One chat for every project</h2>
          <p className="mt-2 max-w-md text-center text-sm leading-relaxed text-muted-foreground">
            The orchestrator knows what's running everywhere. Ask it for an overview, or tell it
            what you want done: it hands the work to the right project manager.
          </p>
          <SuggestionGrid draftKey={draftKey} items={suggestions} />
        </div>
      )}
    />
  );
}
