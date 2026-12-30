import type { DenSnapshot } from "@codeden/contracts";
import { cn } from "cn";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Rooms } from "./live/rooms";
import type { Room } from "./model/room";
import type { Place } from "./use-factory-shown";

/** The rows that aren't a project. */
const EVERYTHING = "";
const NONE = "none";

type Lamp = "needs" | "working" | "off" | "quiet";
interface Entry {
  id: string;
  name: string;
  lamp: Lamp;
  line: string;
}

const LAMPS: Record<Lamp, string> = {
  needs: "bg-primary shadow-[0_0_10px_1px] shadow-primary/60",
  working: "bg-status-running shadow-[0_0_10px_1px] shadow-status-running/60",
  off: "ring-1 ring-current opacity-45",
  quiet: "bg-current opacity-40",
};

/** Each project, and how it is right now. */
function entriesOf(
  places: readonly Place[],
  { projects, items }: DenSnapshot,
  waiting: ReadonlySet<string | null>,
): Entry[] {
  return places.map(({ id, name, line }): Entry => {
    const factory = projects.find((p) => p.id === id);
    if (!factory)
      return waiting.has(id)
        ? { id, name, lamp: "needs", line: `${line} · Needs you` }
        : { id, name, lamp: "quiet", line };
    const { loopState, killSwitch, mergedToday } = factory;
    const own = items.filter((i) => i.projectId === id);
    const working = own.filter((i) => i.working).length;
    // Its project manager can ask as well, which is no piece of work.
    const needs = Math.max(own.filter((i) => i.need).length, waiting.has(id) ? 1 : 0);
    const isOff = killSwitch || loopState === "stopped";
    const facts = [
      ...(needs > 0 ? [needs === 1 ? "Needs you" : `${needs} things need you`] : []),
      ...(isOff && working === 0 ? ["Stopped"] : []),
      ...(working > 0 ? [`${working} ${working === 1 ? "agent" : "agents"} at work`] : []),
      ...(mergedToday > 0 ? [`${mergedToday} shipped today`] : []),
    ];
    return {
      id,
      name,
      lamp: needs > 0 ? "needs" : working > 0 ? "working" : isOff ? "off" : "quiet",
      line: facts.join(" · ") || "Quiet right now",
    };
  });
}

/**
 * Which project the Den shows, beside its other controls and like them out of sight at rest: each
 * with how it is right now, all of them at once, and the way to a new one.
 */
export function ProjectMenu({
  into,
  snapshot,
  places,
  room,
  engine,
  onShow,
  onNew,
  onOpenChange,
}: {
  /** The element every world places where it belongs (`WorldHost.controls`). */
  into: HTMLElement;
  snapshot: DenSnapshot;
  /** The factories, and the projects that are being set up here. */
  places: readonly Place[];
  /** What is shown. */
  room: Room;
  engine: Rooms;
  onShow: (projectId: string | null) => void;
  onNew: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  // One string, so it is drawn again only when it says something else.
  const waiting = useSyncExternalStore(engine.subscribe, () =>
    JSON.stringify(engine.waitingElsewhere.map((place) => place.id)),
  );
  const entries = entriesOf(places, snapshot, new Set(JSON.parse(waiting)));
  const shown = entries.find((entry) => entry.id === room.projectId);
  const name = room.isNew ? "New project" : (shown?.name ?? "All factories");
  return createPortal(
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        className="inline-flex min-h-10 max-w-56 cursor-pointer items-center gap-1.5 rounded-full px-3"
        aria-label={`Showing ${name}. Switch project`}
        data-testid="den-projects"
      >
        <span className="truncate">{name}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="center"
        sideOffset={10}
        collisionPadding={12}
        className="w-80 rounded-2xl p-1.5 shadow-2xl backdrop-blur-xl dark:bg-popover/90"
        data-testid="den-projects-menu"
        // The keyboard goes back to where one writes, not to a control that is about to fade.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DropdownMenuRadioGroup
          value={room.isNew ? NONE : (shown?.id ?? EVERYTHING)}
          onValueChange={(id) => onShow(id === EVERYTHING ? null : id)}
        >
          {entries.map((entry) => (
            <Row
              key={entry.id}
              value={entry.id}
              name={entry.name}
              line={entry.line}
              isShown={entry === shown}
            >
              <span aria-hidden className={cn("size-2 rounded-full", LAMPS[entry.lamp])} />
            </Row>
          ))}
          {entries.length > 1 && (
            <Row
              value={EVERYTHING}
              name="All factories"
              line="Everything at once, with the orchestrator"
              isShown={!shown && !room.isNew}
            >
              <span aria-hidden className="grid grid-cols-2 gap-0.75">
                {["a", "b", "c", "d"].map((dot) => (
                  <span key={dot} className="size-1 rounded-full bg-current opacity-50" />
                ))}
              </span>
            </Row>
          )}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator className="mx-2 my-1.5" />
        <DropdownMenuItem
          className="min-h-13 cursor-pointer gap-3.5 rounded-xl px-3"
          onSelect={onNew}
          data-testid="den-new-project"
        >
          <span className="flex w-4 justify-center">
            <Plus aria-hidden className="size-4" />
          </span>
          <span>
            <span className="block text-sm font-medium">New project</span>
            <span className="block text-xs text-muted-foreground">
              Say what it is, and it gets set up
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
    into,
  );
}

function Row({
  value,
  name,
  line,
  isShown,
  children,
}: {
  value: string;
  name: string;
  line: string;
  isShown: boolean;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenuRadioItem
      value={value}
      className="min-h-13 cursor-pointer gap-3.5 rounded-xl px-3 [&>[data-slot=dropdown-menu-radio-item-indicator]]:hidden"
    >
      <span className="flex w-4 justify-center">{children}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="block truncate text-xs text-muted-foreground">{line}</span>
      </span>
      {isShown && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
    </DropdownMenuRadioItem>
  );
}
