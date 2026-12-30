import { FolderPlus } from "lucide-react";
import { useInvitation } from "@/components/den/welcome/use-invitation";
import { CatchUp } from "@/components/home/catch-up";
import { DenInvitation } from "@/components/on-demand";
import { ProjectPicker } from "@/components/project/project-picker";
import { StartSession } from "@/components/project/start-session";
import { MobileNavButton } from "@/components/shell/mobile-nav";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useHomeProject } from "@/lib/active-project";
import { moveNewSessionDraft } from "@/lib/move-draft";
import { useSnapshot } from "@/lib/queries";
import { useViewport } from "@/lib/viewport";
import { useLayoutStore } from "@/stores/layout";
import { useUiStore } from "@/stores/ui";

/** No projects yet: the one thing to do, and what happens after it. */
function FirstProject() {
  return (
    <div className="mx-auto my-auto flex max-w-md flex-col items-center px-6 pb-[12vh] text-center">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">
        Add your first project
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        A project is a folder with your code, or a repository to clone from GitHub. Once it's here,
        describe a task and an agent starts on it in its own copy.
      </p>
      <Button
        size="lg"
        className="mt-5 px-4"
        onClick={() => useUiStore.getState().setAddProjectOpen(true)}
      >
        <FolderPlus /> Add a project
      </Button>
    </div>
  );
}

/** Home (§13): start something, or see where everything stands. */
export function HomePage() {
  const loaded = useSnapshot().data !== undefined;
  const project = useHomeProject();
  const setProject = useLayoutStore((s) => s.setHomeProject);
  const { drawerNav } = useViewport();
  const invitation = useInvitation(project?.id);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="home">
      {drawerNav && (
        <div className="flex h-[var(--page-bar)] shrink-0 items-center px-4">
          <MobileNavButton />
        </div>
      )}
      <div className="workspace-enter flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
        {!loaded ? (
          <Skeleton className="mx-auto mt-[16vh] h-40 w-4/5 max-w-xl rounded-2xl" />
        ) : !project ? (
          <FirstProject />
        ) : (
          <div className="flex shrink-0 flex-col pt-4 pb-16 md:pt-[11vh]">
            <div className="mb-5 flex flex-col items-center gap-1.5 px-4 text-center">
              <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
                What should we work on?
              </h1>
              <p className="flex max-w-full items-center gap-0.5 text-[15px] text-muted-foreground">
                in
                <ProjectPicker
                  project={project}
                  onPick={(id) => {
                    moveNewSessionDraft(project.id, id);
                    setProject(id);
                  }}
                />
              </p>
            </div>
            <StartSession key={project.id} project={project} />
            {invitation.shown && (
              <div className="mt-10">
                <DenInvitation onAnswered={invitation.answered} onDismiss={invitation.dismiss} />
              </div>
            )}
            <div className="mt-10">
              <CatchUp />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
