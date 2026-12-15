import {
  HARDEN_PLACEMENT_LOCKED_REASON,
  type HardenHandoffTarget,
  type HardenPlacement,
  type Session,
} from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTapTooltip } from "@/components/common/tap-tooltip";
import { TRIGGER_CLASS } from "@/components/composer/model-picker/trigger";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ProtectionWarnings } from "./branch-protection";
import { HandoffDialog } from "./handoff-dialog";
import { HandoffItems, HandoffReadOnly, handoffKey, useHandoffOptions } from "./handoff-menu";
import { NextSessionsDialog } from "./next-sessions-dialog";
import { PLACE_MENU_CLASS, PlaceItems, PlaceNotice, PlaceTrigger } from "./place-menu";
import { costText, PLACE_ICON, timeLeft } from "./place-text";
import { usePlacementDraft } from "./placement-draft";
import { useDraftPlacements, useMinuteClock, useSessionPlacement } from "./use-placements";

/**
 * "Runs on" (`docs/codeharden-cloud-sandboxes.md` §8): where a session runs, in the composer's
 * footer beside the model and permission pickers. In a New session draft it chooses the place
 * (one line in upstream's `draft-options.tsx`); in a running agent session it shows where it
 * runs and chooses where the project's next sessions start (§8.2, option A); in the
 * orchestrator's and PMs' chats it shows "This computer", locked (one line in
 * `session-options.tsx`). Every place, its availability and its reason come from the server.
 */

/** The New session draft's picker: the place its first send starts the session in. */
export function RunsOnDraftPicker({
  projectId,
  provider,
}: {
  projectId: string;
  /** The draft's provider: whether it can sign in where a sandbox runs. */
  provider: string | null;
}) {
  const query = useDraftPlacements(projectId, provider);
  const choice = usePlacementDraft((s) => s.choices[projectId]);
  const data = query.data;
  const known = data?.placements.some((p) => p.backend === choice) ?? false;

  useEffect(() => {
    if (!data) return;
    const { show, reset } = usePlacementDraft.getState();
    show(projectId, data.defaultBackend);
    // A place this server no longer has: the draft starts at the default again.
    if (choice && !known) reset(projectId);
  }, [data, projectId, choice, known]);

  // A server without the fork's sandboxes, or not answered yet: nothing to choose.
  if (!data) return null;
  const value = choice && known ? choice : data.defaultBackend;
  const current = data.placements.find((p) => p.backend === value);
  if (!current) return null;
  // In a sandbox, a repository that requires signed commits is warned about before the start.
  const warn =
    current.where !== "this-computer" && data.protection?.signaturesRequired === true
      ? { available: false }
      : {};
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PlaceTrigger
          place={{ ...current, ...warn }}
          detail={current.region}
          data-signatures-warning={warn.available === false ? "true" : undefined}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={PLACE_MENU_CLASS} data-testid="runs-on-menu">
        <DropdownMenuLabel className="text-2xs">Where this session runs</DropdownMenuLabel>
        {!current.available && (
          <p
            className="px-2 pb-1 text-2xs text-status-waiting"
            data-testid="runs-on-current-unavailable"
          >
            {current.label} can't be used now: choose another place, or fix it first.
          </p>
        )}
        {current.where !== "this-computer" && (
          <ProtectionWarnings protection={data.protection} className="px-2 pb-1.5" />
        )}
        <PlaceItems
          placements={data.placements}
          value={value}
          projectId={projectId}
          onSelect={(place) => usePlacementDraft.getState().choose(projectId, place.backend)}
        />
        <PlaceNotice notice={data.notice} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A running session's picker: the orchestrator and PMs are locked to this computer. */
export function RunsOnSessionPicker({ session }: { session: Session }) {
  if (session.role !== "agent") return <LockedPicker />;
  return <SessionPicker session={session} />;
}

/** "This computer", which can't be changed, and why: on hover, focus, click or tap. */
function LockedPicker() {
  const tip = useTapTooltip();
  const reasonId = useId();
  const Icon = PLACE_ICON["this-computer"];
  return (
    <>
      <Tooltip {...tip.root}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              TRIGGER_CLASS,
              "cursor-not-allowed opacity-60 hover:text-muted-foreground",
            )}
            aria-label="Runs on: This computer"
            aria-disabled
            aria-describedby={reasonId}
            data-testid="runs-on-locked"
            {...tip.trigger}
          >
            <Icon className="size-3.5" />
            This computer
            <Lock className="size-3 opacity-70" />
          </Button>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{HARDEN_PLACEMENT_LOCKED_REASON}</TooltipContent>
      </Tooltip>
      <span id={reasonId} className="sr-only">
        {HARDEN_PLACEMENT_LOCKED_REASON}
      </span>
    </>
  );
}

/** An agent session: where it runs now, and where the project's next sessions start. */
function SessionPicker({ session }: { session: Session }) {
  const query = useSessionPlacement(session);
  const now = useMinuteClock();
  const [moving, setMoving] = useState<HardenPlacement | null>(null);
  const [handing, setHanding] = useState<HardenHandoffTarget | null>(null);
  const handoff = useHandoffOptions(session).data;
  const data = query.data;
  // Once its start placed it (its branch exists now), what it can continue on is asked again.
  const status = data?.place.status;
  const queryClient = useQueryClient();
  useEffect(() => {
    if (status) void queryClient.invalidateQueries({ queryKey: handoffKey(session.id) });
  }, [status, session.id, queryClient]);
  if (!data) return null;
  // Handed over (C10): read-only here, with the way to where it continues.
  if (handoff?.continuedAs) return <HandoffReadOnly options={handoff} />;
  const { place, next } = data;
  const left = timeLeft(place.runExpiresAt, now);
  const facts = [place.region, place.sizeLabel, left, costText(place)].filter(Boolean);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <PlaceTrigger place={place} detail={left ?? place.region} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className={PLACE_MENU_CLASS} data-testid="runs-on-menu">
          <DropdownMenuLabel className="text-2xs">Where this session runs</DropdownMenuLabel>
          <div className="px-2 pb-1.5 text-[13px]" data-testid="runs-on-current">
            {place.label}
            {place.status === "pending" && (
              <span className="text-2xs text-muted-foreground"> · not started there yet</span>
            )}
            {place.status === "gone" && (
              <span className="text-2xs text-muted-foreground"> · its sandbox was removed</span>
            )}
            {facts.length > 0 && (
              <span className="block text-2xs text-muted-foreground">{facts.join(" · ")}</span>
            )}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-2xs">Where new sessions start</DropdownMenuLabel>
          <PlaceItems
            placements={next.placements}
            value={next.defaultBackend}
            projectId={session.projectId}
            onSelect={(target) => {
              if (target.backend !== next.defaultBackend) setMoving(target);
            }}
          />
          <PlaceNotice notice={next.notice} />
          <HandoffItems options={handoff} onPick={setHanding} />
        </DropdownMenuContent>
      </DropdownMenu>
      {handing && (
        <HandoffDialog session={session} target={handing} onClose={() => setHanding(null)} />
      )}
      {moving && (
        <NextSessionsDialog
          session={session}
          current={place}
          target={moving}
          pageDefault={next.placements.find((p) => p.backend === data.pageDefault) ?? null}
          onClose={() => setMoving(null)}
        />
      )}
    </>
  );
}
