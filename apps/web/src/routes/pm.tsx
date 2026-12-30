import { Bot, CircleDot, GitPullRequest, ListTodo, Workflow } from "lucide-react";
import { RoleChat } from "@/components/orchestration/role-chat";
import { SuggestionGrid } from "@/components/orchestration/suggestion-grid";
import { ProjectHeader } from "@/components/project/project-header";
import { useProject } from "@/lib/queries";

const suggestions = [
  { icon: ListTodo, text: "What's running in this project right now?" },
  { icon: CircleDot, text: "Triage the open issues and tell me which are ready" },
  { icon: GitPullRequest, text: "Which pull requests need attention?" },
  { icon: Workflow, text: "Plan the next piece of work and start an agent on it" },
];

/** A project's PM chat (§8.1): triages, plans, starts and steers agent sessions. */
export function PmPage({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  if (!project) return null;
  return (
    <RoleChat
      kind="pm"
      projectId={projectId}
      header={(actions) => <ProjectHeader project={project} section="pm" actions={actions} />}
      empty={(draftKey) => (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
          <Bot className="mb-4 size-8 text-primary" aria-hidden />
          <h2 className="max-w-full text-center text-2xl font-semibold tracking-tight wrap-anywhere text-balance">
            Your project manager for {project.name}
          </h2>
          <p className="mt-2 max-w-md text-center text-sm leading-relaxed text-muted-foreground">
            It sees everything running here, sorts the issues and starts agents on the work. It only
            reads the code; the agents it starts make the changes.
          </p>
          <SuggestionGrid draftKey={draftKey} items={suggestions} />
        </div>
      )}
    />
  );
}
