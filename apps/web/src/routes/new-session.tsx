import { useNavigate } from "@tanstack/react-router";
import { FolderX } from "lucide-react";
import { useEffect } from "react";
import { EmptyState } from "@/components/common/bits";
import { NewSessionHeader } from "@/components/project/new-session-header";
import { ProjectPicker } from "@/components/project/project-picker";
import { StartSession } from "@/components/project/start-session";
import { Skeleton } from "@/components/ui/skeleton";
import { moveNewSessionDraft } from "@/lib/move-draft";
import { useProject, useSnapshot } from "@/lib/queries";
import { useComposerStore } from "@/stores/composer";
import { getNewSessionDraft, useNewSessionStore } from "@/stores/new-session";

/**
 * New session (§13): a draft that looks and works like a session, with the session composer
 * (pickers, attachments, `@` and `/`, the send keys). Nothing exists until the first send starts
 * the session; the draft (text, options, work key) is kept in the browser until then.
 */
export function NewSessionPage({ projectId }: { projectId: string }) {
  const loaded = useSnapshot().data !== undefined;
  const project = useProject(projectId);
  const navigate = useNavigate();
  const workKey = useNewSessionStore((s) => getNewSessionDraft(s, projectId).workKey);
  const { setWorkKey } = useNewSessionStore.getState();

  // Open ready to type, like a session.
  useEffect(() => useComposerStore.getState().focus(), []);

  // Nothing until the snapshot has loaded, so a cold start never flashes "not found".
  if (!loaded) return <Skeleton className="mx-auto my-auto h-40 w-4/5 max-w-xl rounded-2xl" />;
  if (!project) {
    return (
      <EmptyState icon={<FolderX />} title="Project not found" className="flex-1">
        It may have been archived.
      </EmptyState>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="new-session">
      <NewSessionHeader
        project={project}
        workKey={workKey}
        onWorkKey={(key) => setWorkKey(projectId, key)}
      />
      <div className="workspace-enter flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
        <div className="my-auto flex shrink-0 flex-col pt-8 pb-[12vh]">
          <div className="mb-6 flex flex-col items-center gap-1.5 px-4 text-center">
            <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
              What should we work on?
            </h2>
            <p className="flex max-w-full items-center gap-0.5 text-[15px] text-muted-foreground">
              in
              <ProjectPicker
                project={project}
                onPick={(id) => {
                  moveNewSessionDraft(projectId, id);
                  void navigate({ to: "/projects/$projectId/new", params: { projectId: id } });
                }}
              />
            </p>
          </div>
          <StartSession project={project} />
        </div>
      </div>
    </div>
  );
}
