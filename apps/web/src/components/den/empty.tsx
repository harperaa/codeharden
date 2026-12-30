import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useActiveProject } from "@/lib/active-project";
import { useTutorialData } from "./tutorial/use-tutorial";

function Quiet({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action: ReactNode;
}) {
  return (
    <main className="fixed inset-0 flex flex-col items-center justify-center bg-background px-6 pb-[8vh] text-center text-foreground">
      <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
      <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">{children}</p>
      <div className="mt-6 flex flex-col items-center gap-3">{action}</div>
    </main>
  );
}

const leaveClass = "min-h-10 px-3 text-sm text-muted-foreground hover:text-foreground";

/** The Den shows factories, and there is none yet: how to get one. */
export function NoFactory({
  onLeave,
  onNew,
  onTutorial,
}: {
  onLeave: () => void;
  /** Sets a project up in the conversation. */
  onNew: () => void;
  /** Builds a first small factory right here, step by step. */
  onTutorial: () => void;
}) {
  const project = useActiveProject();
  // Put aside before there was a factory, it goes on where it was.
  const isAside = useTutorialData().data?.status === "left";
  return (
    <Quiet
      title="There's no factory yet"
      action={
        <>
          <Button size="lg" className="px-4" onClick={onTutorial}>
            {isAside ? "Carry on with the tutorial" : "Show me with a small app"}
          </Button>
          <Button size="lg" variant="outline" className="px-4" onClick={onNew}>
            Start a new project
          </Button>
          {project && (
            <Button size="lg" variant="outline" className="px-4" asChild>
              <Link
                to="/projects/$projectId"
                params={{ projectId: project.id }}
                search={{ tab: "settings" }}
              >
                Set up {project.name}
              </Link>
            </Button>
          )}
          <button type="button" className={leaveClass} onClick={onLeave}>
            Open full app
          </button>
        </>
      }
    >
      The Den shows projects that run as a software factory or a dark factory. Build a small one
      together first, start one of your own, or turn one on for a project you have. It appears here
      by itself.
    </Quiet>
  );
}

/** The factories couldn't be read at all, so there is nothing true to show. */
export function NotLoaded({ error, onLeave }: { error: Error; onLeave: () => void }) {
  return (
    <Quiet
      title="The Den couldn't load"
      action={
        <>
          <Button size="lg" className="px-4" onClick={() => window.location.reload()}>
            Try again
          </Button>
          <button type="button" className={leaveClass} onClick={onLeave}>
            Open full app
          </button>
        </>
      }
    >
      {error.message}
    </Quiet>
  );
}
