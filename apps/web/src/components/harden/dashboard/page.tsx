import type { DashboardActionKind, DashboardItem } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CircleCheckBig, FolderPlus, LayoutDashboard, TriangleAlert } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { platform } from "@/lib/platform";
import { PageHeader } from "@/routes/page-header";
import { useUiStore } from "@/stores/ui";
import { ActionDialog, SyncDecisionDialog, useRealInDevPreview } from "./action-dialog";
import { demoAskedInUrl, useDashboardDemo } from "./demo-state";
import { IssueRows } from "./issue-rows";
import { ItemRow } from "./item-row";
import {
  filterItems,
  groupItems,
  orderedLines,
  PAGE_ROWS,
  projectItems,
  STAT_LABELS,
} from "./logic";
import { ProjectLine } from "./project-line";
import { DashboardToolbar } from "./toolbar";
import { TrendStrip } from "./trend-strip";
import { useDashboardAction, useDashboardRollup, useDashboardSettings } from "./use-dashboard";
import {
  type DashboardStatFilter,
  type DashboardViewState,
  filtersActive,
  useView,
} from "./view-state";

/** Rows of one list, a page at a time. */
function Rows({
  items,
  limit,
  render,
}: {
  items: DashboardItem[];
  limit: number;
  render: (item: DashboardItem) => React.ReactNode;
}) {
  const [shown, setShown] = useState(limit);
  return (
    <>
      <ul>{items.slice(0, shown).map(render)}</ul>
      {items.length > shown && (
        <div className="border-b border-border/60 px-3 py-1.5">
          <Button size="xs" variant="ghost" onClick={() => setShown(shown + limit)}>
            Show {Math.min(limit, items.length - shown)} more of {items.length - shown}
          </Button>
        </div>
      )}
    </>
  );
}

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
      data-testid="dashboard-state"
    >
      <span className="text-muted-foreground [&_svg]:size-8">{icon}</span>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children && <div className="max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

/**
 * Why a project shows nothing: its own figure's filter, the page-wide filters, or nothing waits.
 * Another project's figure never makes this one say "no items match".
 */
function emptyText(
  v: Pick<DashboardViewState, "search" | "types" | "states" | "needsYouOnly">,
  stat: DashboardStatFilter | null,
): string {
  if (filtersActive({ ...v, stat: {} })) return "No items match the filters.";
  if (stat) return `No ${STAT_LABELS[stat].toLowerCase()} here.`;
  return "Nothing waits on you here.";
}

/** The demo view, with the seeded scenario: loaded only when demo data is asked for. */
const DemoView = lazy(() => import("./demo-view"));

/**
 * The Dashboard (`docs/codeharden-dashboard.md`). On a server that runs with the Fake provider
 * (development and the Dev preview only, `devPreview`), a banner offers demo data, and this
 * browser may show the seeded scenario instead; everywhere else it is the real page.
 */
export function DashboardPage() {
  const { data } = useDashboardRollup();
  const dev = data?.devPreview === true;
  const demo = useDashboardDemo();
  useEffect(() => {
    if (dev && demoAskedInUrl()) demo.set(true);
  }, [dev, demo.set]);
  if (dev && demo.on) {
    return (
      <Suspense fallback={<Skeleton className="m-4 h-40" />}>
        <DemoView onExit={() => demo.set(false)} />
      </Suspense>
    );
  }
  return (
    <DashboardView
      top={
        dev ? (
          <DevBanner empty={(data?.projects.length ?? 0) === 0} onShow={() => demo.set(true)} />
        ) : null
      }
    />
  );
}

/** The Dev preview banner's words: a preview's home can hold real projects, signed in to GitHub. */
export function devBannerText(empty: boolean): string {
  return empty
    ? "Development preview: no real work here yet."
    : "Development preview: these projects are real; Merge and the other buttons act on them and on GitHub.";
}

/**
 * The Dev preview's banner: shown only when the server runs with the Fake provider. It says
 * "no real work here yet" only when that is true, and that the buttons are real otherwise.
 */
function DevBanner({ empty, onShow }: { empty: boolean; onShow: () => void }) {
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-primary/40 bg-primary/10 px-4 py-2 text-sm"
      role="note"
      data-testid="dashboard-dev-banner"
    >
      <span className="font-medium">{devBannerText(empty)}</span>
      <Button size="xs" onClick={onShow}>
        Show demo data
      </Button>
    </div>
  );
}

/**
 * The page itself, over whichever client it is given (the server's, or the demo's in-browser
 * one): every project's work that waits on you, with a brief, merge confidence and risk, and the
 * action that moves each item on. `top` is a bar shown above everything (the Dev preview's).
 */
export function DashboardView({ top = null }: { top?: React.ReactNode }) {
  const { data, error, isLoading, refetch } = useDashboardRollup();
  const v = useView();
  const navigate = useNavigate();
  const openAddProject = useUiStore((s) => s.setAddProjectOpen);
  const action = useDashboardAction();
  const { refresh } = useDashboardSettings();
  const realPreview = useRealInDevPreview();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // The confirm keeps only which item: it always shows (and acts on) the item as the server
  // answers now, never a copy from when the button was pressed.
  const [confirm, setConfirm] = useState<{
    itemId: string;
    action: DashboardActionKind;
  } | null>(null);
  const [sync, setSync] = useState<DashboardItem | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const lines = orderedLines(data?.projects ?? []);
  const names = new Map(lines.map((l) => [l.projectId, l.name]));
  const items = filterItems(data?.items ?? [], v, (id) => names.get(id) ?? "");
  const needsYou = data?.items.filter((i) => i.needsYou).length ?? 0;

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const go = (href: string) => {
    if (href.startsWith("http")) platform.openExternal(href);
    else void navigate({ href });
  };
  const onAction = (item: DashboardItem, kind: DashboardActionKind) => {
    const link = (k: string) => item.links.find((l) => l.kind === k);
    if (kind === "sync_decision") return setSync(item);
    if (kind === "answer") {
      const inbox = link("inbox")?.to;
      return go(inbox ?? "/inbox");
    }
    if (kind === "open") {
      // A security hold or a sandbox record is decided in Settings, so that comes first.
      const target =
        link("settings")?.to ??
        link("session")?.to ??
        link("factory_item")?.to ??
        link("pr")?.url ??
        link("issue")?.url ??
        link("inbox")?.to ??
        link("project")?.to;
      return target ? go(target) : undefined;
    }
    // In a development preview with real projects, even a one-click action asks first and names
    // what real thing it acts on.
    if (realPreview || item.actions.find((a) => a.kind === kind)?.confirm)
      return setConfirm({ itemId: item.id, action: kind });
    action.mutate({ itemId: item.id, action: kind });
  };
  const row = (item: DashboardItem, flat: boolean) => (
    <ItemRow
      key={item.id}
      item={item}
      projectName={flat ? (names.get(item.projectId) ?? null) : null}
      now={now}
      expanded={expanded.has(item.id)}
      onToggle={() => toggle(item.id)}
      onAction={onAction}
      onRefresh={(id) => refresh.mutate(id)}
      busy={action.isPending}
    />
  );

  let body: React.ReactNode;
  if (isLoading) {
    body = (
      <div className="space-y-2 p-4" data-testid="dashboard-loading">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  } else if (error || !data) {
    body = (
      <State icon={<TriangleAlert />} title="The dashboard couldn't be loaded">
        <p>{error instanceof Error ? error.message : "No answer from the server."}</p>
        <Button className="mt-3" size="sm" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </State>
    );
  } else if (data.projects.length === 0) {
    body = (
      <State icon={<FolderPlus />} title="No projects yet">
        <p>Add a project and what waits on you across it shows up here.</p>
        <Button className="mt-3" size="sm" onClick={() => openAddProject(true)}>
          Add a project
        </Button>
      </State>
    );
  } else if (data.items.length === 0) {
    body = (
      <State icon={<CircleCheckBig />} title="All clear">
        <p>Nothing waits on you in any project.</p>
      </State>
    );
  } else if (v.view === "project") {
    const visible = lines.map((line) => ({
      line,
      list: projectItems(items, line.projectId, v.stat[line.projectId]),
    }));
    body = (
      <div>
        {visible.map(({ line, list }) => (
          <section key={line.projectId} aria-label={line.name}>
            <ProjectLine
              line={line}
              folded={Boolean(v.folded[line.projectId])}
              stat={v.stat[line.projectId] ?? null}
              shown={list.length}
              total={data.items.filter((i) => i.projectId === line.projectId).length}
              onToggle={() => v.toggleFold(line.projectId)}
              onStat={(stat) => v.toggleStat(line.projectId, stat)}
            />
            {!v.folded[line.projectId] &&
              (v.stat[line.projectId] === "issues" ? (
                <IssueRows issues={line.issues} total={line.stats.issues} now={now} />
              ) : list.length ? (
                <Rows items={list} limit={PAGE_ROWS.project} render={(i) => row(i, false)} />
              ) : (
                <p className="border-b border-border/60 px-10 py-2 text-xs text-muted-foreground">
                  {emptyText(v, v.stat[line.projectId] ?? null)}
                </p>
              ))}
          </section>
        ))}
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <State icon={<CircleCheckBig />} title="No items match">
        <Button size="sm" variant="outline" onClick={v.resetFilters}>
          Reset filters
        </Button>
      </State>
    );
  } else {
    body = groupItems(items, v.view, now).map((g) => (
      <section key={g.key} aria-label={g.label}>
        {v.view !== "all" && (
          <h2 className="sticky top-0 z-10 border-b border-border bg-card/95 px-3 py-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase backdrop-blur">
            {g.label} <span className="font-normal">({g.items.length})</span>
          </h2>
        )}
        <Rows items={g.items} limit={PAGE_ROWS.flat} render={(i) => row(i, true)} />
      </section>
    ));
  }

  return (
    <>
      <PageHeader
        icon={<LayoutDashboard />}
        title="Dashboard"
        meta={
          data
            ? `${needsYou} need${needsYou === 1 ? "s" : ""} you · ${data.items.length} item${data.items.length === 1 ? "" : "s"} · ${data.projects.length} project${data.projects.length === 1 ? "" : "s"}`
            : undefined
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto bg-card" data-testid="dashboard-page">
        {top}
        {data && !data.storage.ok && (
          <p
            className="border-b border-status-waiting/40 bg-status-waiting/10 px-4 py-2 text-xs"
            role="status"
          >
            {data.storage.message}
          </p>
        )}
        {data && data.projects.length > 0 && <TrendStrip projects={data.projects} />}
        {data && data.projects.length > 0 && (
          <DashboardToolbar
            projectIds={data.projects.map((p) => p.projectId)}
            summaries={data.summaries}
          />
        )}
        {body}
      </div>
      <ActionDialog
        item={confirm ? (data?.items.find((i) => i.id === confirm.itemId) ?? null) : null}
        action={confirm?.action ?? null}
        onClose={() => setConfirm(null)}
      />
      <SyncDecisionDialog item={sync} onClose={() => setSync(null)} />
    </>
  );
}
