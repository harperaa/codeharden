import {
  DASHBOARD_DAILY_CAP_MAX,
  type DashboardItemKind,
  DashboardItemState,
  type DashboardSummariesStatus,
} from "@codeden/contracts";
import {
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  FilterX,
  Search,
  Settings2,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ScaleLegend } from "./legend";
import { KIND_LABELS, STATE_LABELS, VIEW_LABELS } from "./logic";
import { useDashboardSettings } from "./use-dashboard";
import { type DashboardView, filtersActive, useDashboardView } from "./view-state";

const SUMMARY_WORDS: Record<DashboardSummariesStatus["model"], string> = {
  available: "on",
  none: "no model",
  capped: "today's cap reached",
  off: "off",
};

/** Briefs: on or off and the daily cap, with how many were written today. */
function SummariesControl({ status }: { status: DashboardSummariesStatus | undefined }) {
  const { settings, save } = useDashboardSettings();
  const current = settings.data;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className="text-muted-foreground">
          <Settings2 />
          {/* One text box, so the button's gap never falls between the word and its colon. */}
          <span>
            Briefs
            <span className="hidden sm:inline">
              {`: ${
                status
                  ? `${status.usedToday} of ${status.dailyCap} today · ${SUMMARY_WORDS[status.model]}`
                  : "…"
              }`}
            </span>
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 text-sm">
        <p className="text-xs text-muted-foreground">
          Briefs and score adjustments are written by your utility model through the app's own
          provider, one small call per item when it changes. Without a model, or past the cap, the
          brief is written from the facts.
        </p>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="dashboard-briefs-on">Write briefs with the model</label>
          <Switch
            id="dashboard-briefs-on"
            checked={current?.summaries.enabled ?? true}
            disabled={!current || save.isPending}
            onCheckedChange={(enabled) =>
              current && save.mutate({ summaries: { ...current.summaries, enabled } })
            }
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="dashboard-briefs-cap">At most per day</label>
          <Input
            id="dashboard-briefs-cap"
            type="number"
            min={0}
            max={DASHBOARD_DAILY_CAP_MAX}
            className="h-7 w-20"
            disabled={!current || save.isPending}
            defaultValue={current?.summaries.dailyCap ?? 40}
            key={current?.summaries.dailyCap ?? "loading"}
            onBlur={(e) => {
              const cap = Math.max(
                0,
                Math.min(DASHBOARD_DAILY_CAP_MAX, Math.round(Number(e.target.value) || 0)),
              );
              if (current && cap !== current.summaries.dailyCap) {
                save.mutate({ summaries: { ...current.summaries, dailyCap: cap } });
              }
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Search, view, filters, the three fold/reset buttons and the briefs' switch. */
export function DashboardToolbar({
  projectIds,
  summaries,
}: {
  projectIds: string[];
  summaries: DashboardSummariesStatus | undefined;
}) {
  const v = useDashboardView();
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const active = filtersActive(v);
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5 sm:gap-1.5 sm:px-4 sm:py-2">
      <div className="relative w-full sm:w-56">
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={v.search}
          onChange={(e) => v.setSearch(e.target.value)}
          placeholder="Search title, project, #PR"
          aria-label="Search the dashboard"
          className="h-8 pl-7"
        />
      </div>
      {/* Closes once a view is picked: one choice, nothing else to do in it. */}
      <DropdownMenu open={viewMenuOpen} onOpenChange={setViewMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            {VIEW_LABELS[v.view]} <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>View</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={v.view}
            onValueChange={(view) => {
              v.setView(view as DashboardView);
              setViewMenuOpen(false);
            }}
          >
            {(Object.keys(VIEW_LABELS) as DashboardView[]).map((view) => (
              <DropdownMenuRadioItem key={view} value={view}>
                {VIEW_LABELS[view]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            Type{v.types.length ? ` (${v.types.length})` : ""} <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {(Object.keys(KIND_LABELS) as DashboardItemKind[]).map((kind) => (
            <DropdownMenuCheckboxItem
              key={kind}
              checked={v.types.includes(kind)}
              onCheckedChange={() => v.toggleType(kind)}
              onSelect={(e) => e.preventDefault()}
            >
              {KIND_LABELS[kind]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            State{v.states.length ? ` (${v.states.length})` : ""} <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {DashboardItemState.options.map((state) => (
            <DropdownMenuCheckboxItem
              key={state}
              checked={v.states.includes(state)}
              onCheckedChange={() => v.toggleState(state)}
              onSelect={(e) => e.preventDefault()}
            >
              {STATE_LABELS[state]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="flex h-8 items-center gap-1.5 px-1 text-xs">
        <Switch
          id="dashboard-needs-you"
          checked={v.needsYouOnly}
          onCheckedChange={v.setNeedsYouOnly}
        />
        <label htmlFor="dashboard-needs-you">Needs you only</label>
      </div>
      <ScaleLegend />
      {/* On a phone the three buttons are icons (their words stay for screen readers). */}
      <div className="ml-auto flex flex-wrap items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => v.collapseAll(projectIds)}
          disabled={v.view !== "project"}
          title={v.view === "project" ? "Collapse all" : "Projects fold in the By project view"}
        >
          <ChevronsDownUp /> <span className="sr-only sm:not-sr-only">Collapse all</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={v.expandAll}
          disabled={v.view !== "project"}
          title={v.view === "project" ? "Expand all" : "Projects fold in the By project view"}
        >
          <ChevronsUpDown /> <span className="sr-only sm:not-sr-only">Expand all</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={v.resetFilters}
          disabled={!active}
          title="Reset filters"
        >
          <FilterX /> <span className="sr-only sm:not-sr-only">Reset filters</span>
        </Button>
        <SummariesControl status={summaries} />
      </div>
    </div>
  );
}
