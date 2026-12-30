import type { DenSnapshot, Snapshot } from "@codeden/contracts";
import { isFactoryMode } from "@codeden/contracts";
import { useMemo, useRef, useState } from "react";
import { MODE_LABEL } from "@/components/factory/meta";
import { useArrival } from "./arrival";
import { usePicked } from "./model/picked-factory";
import { ALL, newRoom, projectRoom, type Room } from "./model/room";
import { beginNewProject, showProject, useScope } from "./model/scope";

/** A project the Den can show, with what is said when one goes there. */
export interface Place {
  id: string;
  name: string;
  line: string;
  isFactory: boolean;
}

/** The factories, and then the projects that were started here and are none yet. */
function placesOf(den: DenSnapshot | undefined, app: Snapshot | undefined): Place[] {
  const factories = (den?.projects ?? []).map(({ id, name, mode }) => ({
    id,
    name,
    line: MODE_LABEL[mode],
    isFactory: true,
  }));
  const settingUp = (app?.settings.den.settingUp ?? []).flatMap((id) => {
    const project = app?.projects.find((p) => p.id === id);
    if (!project || isFactoryMode(project.autonomyMode)) return [];
    return [{ id, name: project.name, line: "Being set up", isFactory: false }];
  });
  return [...factories, ...settingUp.filter((p) => !factories.some((f) => f.id === p.id))];
}

/**
 * Which room of the Den is shown: a project's, with its own project manager, the one of all of
 * them, or the one where a new project is named. With a single project that is the room, and there
 * is none of all. `isGuided`: the tutorial runs, whose guide has the room of all of them until the
 * person goes somewhere else.
 */
export function useFactoryShown(
  den: DenSnapshot | undefined,
  app: Snapshot | undefined,
  isGuided: boolean,
) {
  const { projectId: chosen, newSince, made } = useScope();
  const { place, go } = useArrival();
  const known = useMemo(() => placesOf(den, app), [den, app]);
  const isMade = made !== null && !known.some((p) => p.id === made.id);
  const places = isMade ? [...known, { ...made, line: "Being set up", isFactory: false }] : known;
  const [isHeld, setHeld] = useState(isGuided);
  if (isGuided && !isHeld) setHeld(true);

  const only = places.length === 1 ? places[0] : undefined;
  const shownId = (places.find((p) => p.id === chosen) ?? only)?.id;
  const room = useMemo((): Room => {
    if (isHeld) return ALL;
    if (newSince !== null) return newRoom(newSince);
    return shownId ? projectRoom(shownId) : ALL;
  }, [isHeld, newSince, shownId]);

  /** Where one is on the way to: picked again within that moment, the last one counts. */
  const heading = useRef<string | null>(null);
  const goTo = (key: string, to: { name: string; line: string }, change: () => void) => {
    if ((heading.current ?? room.key) === key) return;
    heading.current = key;
    go(to, () => {
      heading.current = null;
      setHeld(false);
      change();
    });
  };
  const show = (projectId: string | null) => {
    const { made: fresh } = useScope.getState();
    const target =
      places.find((p) => p.id === projectId) ??
      (fresh?.id === projectId && fresh ? { ...fresh, line: "Being set up" } : only);
    const to = target ?? { name: "All factories", line: `${places.length} at once` };
    goTo(target ? projectRoom(target.id).key : ALL.key, to, () => {
      showProject(target?.id ?? null);
      // Its settings are the ones the cog opens on.
      if (target) usePicked.setState({ projectId: target.id, among: null });
    });
  };
  /** A room of its own for a new project. */
  const startNew = () => {
    if (room.isNew) return;
    goTo("new", { name: "New project", line: "Say what it is, and it gets set up" }, () =>
      beginNewProject(),
    );
  };
  /** Back from there to the project that was shown before, or all of them. */
  const leaveNew = () => show(chosen);
  return { room, places, show, startNew, leaveNew, place };
}
