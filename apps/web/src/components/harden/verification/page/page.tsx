import type { VerificationPageDays } from "@codeden/contracts";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  FolderPlus,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/routes/page-header";
import { AllFigures3b } from "./project-3b";
import { Figures, ProjectBlock, Trend } from "./project-block";
import { ALL_PROJECTS_ID } from "./rules";
import { RulesStrip } from "./rules-strip";
import { SharedSection } from "./shared-section";
import { useVerificationPage } from "./use-verification";
import { useVerificationView } from "./view-state";

/**
 * The Verification page, under the Dashboard (`docs/codeharden-verification-page.md`): per
 * project, what verification found, from the record. A lazy route: nothing here loads with the
 * app's entry.
 */

const WINDOWS: VerificationPageDays[] = [7, 30, 90];

function State({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className="flex flex-col items-center gap-2 px-6 py-16 text-center"
      data-testid="verification-state"
    >
      <span className="text-muted-foreground [&_svg]:size-8">{icon}</span>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children && <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function VerificationPage() {
  const [days, setDays] = useState<VerificationPageDays>(30);
  const { data, isLoading, error, refetch } = useVerificationPage(days);
  // What is only followed (releases, nightly runs, syncs) is something to show too.
  const runs =
    data?.projects.reduce(
      (n, p) =>
        n + p.runs + p.open.length + p.releases.length + p.nightlies.length + p.syncs.length,
      0,
    ) ?? 0;
  const collapseAll = useVerificationView((s) => s.collapseAll);
  const expandAll = useVerificationView((s) => s.expandAll);

  let body: React.ReactNode;
  // Whether the All projects section, the home of rule 1's measures, is on the page.
  let recordsShown = false;
  if (isLoading) {
    body = (
      <div className="space-y-2 p-4" data-testid="verification-loading">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  } else if (error || !data) {
    body = (
      <State icon={<TriangleAlert />} title="The Verification page couldn't be loaded">
        <p>{error instanceof Error ? error.message : "No answer from the server."}</p>
        <Button className="mt-3" size="sm" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </State>
    );
  } else if (data.projects.length === 0) {
    body = (
      <State icon={<FolderPlus />} title="No GitHub projects yet">
        <p>Verification checks pull requests, so it needs a project on GitHub.</p>
      </State>
    );
  } else if (runs === 0 && data.all.measures.finishedPrs === 0) {
    // The projects stay below the note: recording an escape doesn't need a run in this window.
    body = (
      <>
        <State icon={<ShieldCheck />} title="Nothing verified yet">
          <p>
            Verification is on in software and dark factory projects unless you switched it off in
            the project's PM strip: their next pull request is verified. In any other project, ask
            its PM to verify a pull request. What each run finds shows up here.
          </p>
        </State>
        {data.projects.map((p) => (
          <ProjectBlock key={p.projectId} view={p} range={data.range} days={days} />
        ))}
      </>
    );
  } else {
    recordsShown = true;
    body = (
      <>
        <section
          id={ALL_PROJECTS_ID}
          aria-label="All projects"
          className="scroll-mt-2 space-y-2 border-b border-border px-3 py-3"
          data-testid="verification-all"
        >
          <h2 className="text-sm font-semibold">All projects</h2>
          <Figures m={data.all.measures} days={days} />
          <AllFigures3b all={data.all} days={days} />
          <Trend range={data.range} series={data.all.series} />
          <SharedSection />
        </section>
        {data.projects.map((p) => (
          <ProjectBlock key={p.projectId} view={p} range={data.range} days={days} />
        ))}
      </>
    );
  }

  return (
    <>
      <PageHeader
        icon={<ShieldCheck />}
        title="Verification"
        meta={
          data
            ? `${data.projects.length} project${data.projects.length === 1 ? "" : "s"}`
            : undefined
        }
        actions={
          data && data.projects.length > 0 ? (
            // On a phone the two buttons are icons (their words stay for screen readers).
            <>
              <Button size="sm" variant="ghost" onClick={collapseAll} title="Collapse all">
                <ChevronsDownUp /> <span className="sr-only sm:not-sr-only">Collapse all</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => expandAll(data.projects.map((p) => p.projectId))}
                title="Expand all"
              >
                <ChevronsUpDown /> <span className="sr-only sm:not-sr-only">Expand all</span>
              </Button>
            </>
          ) : undefined
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto bg-card" data-testid="verification-page">
        <RulesStrip recordsShown={recordsShown} />
        <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
          {WINDOWS.map((d) => (
            <Button
              key={d}
              size="xs"
              variant="ghost"
              aria-pressed={days === d}
              className={cn(days === d && "bg-muted font-semibold")}
              onClick={() => setDays(d)}
            >
              {d}d
            </Button>
          ))}
        </div>
        {data && data.intakeSkipped > 0 && (
          <p
            className="border-b border-border px-4 py-2 text-xs text-muted-foreground"
            role="status"
          >
            {data.intakeSkipped} event{data.intakeSkipped === 1 ? "" : "s"} of the factory's log
            couldn't be read and {data.intakeSkipped === 1 ? "was" : "were"} skipped: the factory's
            figures may miss a little.
          </p>
        )}
        {data?.record && (
          <p
            className="border-b border-status-waiting/40 bg-status-waiting/10 px-4 py-2 text-xs"
            role="status"
          >
            {data.record}
          </p>
        )}
        {body}
      </div>
    </>
  );
}
