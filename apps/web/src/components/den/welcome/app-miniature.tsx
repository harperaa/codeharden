import {
  Bot,
  Check,
  FileDiff,
  House,
  Inbox,
  PanelRight,
  Search,
  Settings,
  SquarePen,
  SquareTerminal,
} from "lucide-react";
import type { ReactNode } from "react";
import { StatusDot } from "@/components/common/status-dot";
import { Logo } from "@/components/shell/logo";
import type { Tone } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { DenEngine, DenWork, WorkState } from "../model/engine";
import { type PictureSize, Scaled } from "./scaled";
import { type OpenSession, useOpenSession, useWorks } from "./use-example-session";

const TONE: Partial<Record<WorkState, Tone>> = {
  working: "running",
  checking: "running",
  needs: "waiting",
  failed: "failed",
  done: "done",
};

const row = "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px]";

/**
 * The full app in miniature, drawn from the same example as the Den's picture beside it: its
 * projects and their sessions, one session open with what its agent does, and what it changed.
 * A drawing of the app, not a screenshot: every name and dot in it is the example's own.
 */
export function AppMiniature({
  engine,
  size,
  className,
}: {
  engine: DenEngine;
  size: PictureSize;
  className?: string;
}) {
  const works = useWorks(engine);
  const open = useOpenSession(engine);
  return (
    <Scaled size={size} className={cn("bg-background text-foreground", className)}>
      <div className="flex size-full text-[13px]">
        <Projects engine={engine} works={works} open={open.work} />
        {open.work && <Session {...open} work={open.work} />}
        {size.width > 900 && <Changes lines={open.edits} />}
      </div>
    </Scaled>
  );
}

function Projects({
  engine,
  works,
  open,
}: {
  engine: DenEngine;
  works: DenWork[];
  open: DenWork | null;
}) {
  const waiting = works.filter((w) => w.need).length;
  return (
    <div className="flex w-64 shrink-0 flex-col gap-px border-r border-sidebar-border bg-sidebar p-3 text-sidebar-foreground">
      <div className="mb-3 flex h-8 items-center gap-2.5 px-2 text-sm font-semibold">
        <Logo className="size-6" /> CodeDen
      </div>
      <div
        className={cn(row, "mb-1 border border-sidebar-border bg-sidebar-accent/60 font-medium")}
      >
        <SquarePen className="size-4" /> New session
      </div>
      <Place icon={<House />}>Home</Place>
      <Place icon={<Inbox />} count={waiting}>
        Inbox
      </Place>
      <Place icon={<Bot />}>Orchestrator</Place>
      <Place icon={<Search />}>Search</Place>
      {engine.state.projects.map((project) => (
        <div key={project.id}>
          <div className={cn(row, "mt-2 font-medium")}>
            <span className="flex size-4.5 items-center justify-center rounded bg-foreground/10 text-[10px]">
              {project.name[0]}
            </span>
            {project.name}
          </div>
          {works
            .filter((w) => w.projectId === project.id)
            .slice(0, 4)
            .map((work) => (
              <div
                key={work.id}
                className={cn(row, "ml-5", work === open && "bg-sidebar-accent font-medium")}
              >
                <StatusDot tone={TONE[work.state] ?? "idle"} className="[&>.animate-ping]:hidden" />
                <span className="truncate">{work.title}</span>
              </div>
            ))}
        </div>
      ))}
      <Place icon={<Settings />} className="mt-auto">
        Settings
      </Place>
    </div>
  );
}

function Place({
  icon,
  count = 0,
  className,
  children,
}: {
  icon: ReactNode;
  count?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn(row, "[&_svg]:size-4 [&_svg]:text-muted-foreground", className)}>
      {icon}
      <span className="flex-1">{children}</span>
      {count > 0 && <span className="font-medium text-status-waiting">{count}</span>}
    </div>
  );
}

function Session({ work, steps }: OpenSession & { work: DenWork }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-5">
        <StatusDot tone={TONE[work.state] ?? "idle"} className="[&>.animate-ping]:hidden" />
        <span className="flex-1 truncate text-sm font-medium">{work.title}</span>
        <SquareTerminal className="size-4 text-muted-foreground" />
        <PanelRight className="size-4 text-muted-foreground" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden px-6 pt-6">
        <div className="mb-2 max-w-[80%] self-end rounded-2xl rounded-br-md bg-message px-3.5 py-2 text-sm leading-relaxed">
          Work on #{work.number}: {work.title}
        </div>
        {steps.map((step, i) => (
          <div
            key={step.id}
            className="fade-in-0 flex animate-in items-center gap-2.5 text-muted-foreground duration-500"
          >
            {i === steps.length - 1 && work.state === "working" ? (
              <StatusDot tone="running" className="mx-1 [&>.animate-ping]:hidden" />
            ) : (
              <Check className="size-4" />
            )}
            <span className={cn(i === steps.length - 1 && "text-foreground")}>{step.label}</span>
          </div>
        ))}
      </div>
      <div className="mx-5 mb-5 flex h-24 shrink-0 flex-col justify-between rounded-2xl border border-border bg-card px-4 py-3 text-muted-foreground">
        Queue a follow-up, or steer the running turn
        <span className="size-7 self-end rounded-full bg-primary/40" />
      </div>
    </div>
  );
}

const TABS = ["Changes", "Files", "Browser", "Terminal", "GitHub"];

/** Every edit of the open session adds a few lines here; the lines are drawn, not written. */
function Changes({
  lines,
}: {
  lines: { id: number; width: number; tone: "add" | "cut" | "same" }[];
}) {
  const added = lines.filter((l) => l.tone === "add").length;
  const cut = lines.filter((l) => l.tone === "cut").length;
  return (
    <div className="flex w-[23rem] shrink-0 flex-col border-l border-border">
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border px-3">
        {TABS.map((tab, i) => (
          <span
            key={tab}
            className={cn(
              "rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground",
              i === 0 && "bg-accent font-medium text-foreground",
            )}
          >
            {tab}
          </span>
        ))}
      </div>
      <div className="flex h-11 items-center gap-2 px-4 text-xs">
        <FileDiff className="size-4 text-muted-foreground" />
        <span className="flex-1 font-medium">All changes</span>
        <span className="text-status-done">+{added}</span>
        <span className="text-status-failed">-{cut}</span>
      </div>
      <div className="mx-3 mb-3 flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card py-2 empty:hidden">
        {lines.map(({ id, width, tone }) => (
          <div
            key={id}
            className={cn(
              "fade-in-0 flex h-5 shrink-0 animate-in items-center gap-4 px-4 duration-500",
              tone === "add" && "bg-status-done/15",
              tone === "cut" && "bg-status-failed/15",
            )}
          >
            <span className="h-1.5 w-2.5 rounded-full bg-muted-foreground/25" />
            <span
              className="h-1.5 rounded-full bg-muted-foreground/45"
              style={{ width: `${width}%`, marginLeft: `${(id * 7) % 4 === 0 ? 0 : 6}%` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
