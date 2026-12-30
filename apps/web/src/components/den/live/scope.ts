import type { DenSnapshot } from "@codeden/contracts";
import type { Room } from "../model/room";
import type { LiveNeed } from "./needs";
import type { Everything } from "./ports";
import { pausedOf, waitsForPerson } from "./sayings";

/** The snapshot as if there were no factory at all. */
const nothingOf = (snapshot: DenSnapshot): DenSnapshot => ({
  ...snapshot,
  projects: [],
  items: [],
  stopped: false,
  draining: false,
  mergedToday: 0,
});

/** The snapshot as a room sees it: one factory, all of them, or none while it isn't one yet. */
export function inRoom(snapshot: DenSnapshot, { projectId, isNew }: Room): DenSnapshot {
  if (projectId === null) return isNew ? nothingOf(snapshot) : snapshot;
  const project = snapshot.projects.find((p) => p.id === projectId);
  if (!project) return nothingOf(snapshot);
  const isToldToStop = project.killSwitch || project.loopState === "stopped";
  return {
    ...snapshot,
    projects: [project],
    items: snapshot.items.filter((i) => i.projectId === projectId),
    stopped: isToldToStop && project.stillRunning.length === 0,
    draining: project.loopState === "draining",
    mergedToday: project.mergedToday,
  };
}

/** Where else something waits for the person. `id`: the project to go to; null: all of them. */
export interface WaitingPlace {
  id: string | null;
  name: string;
}

/**
 * Where something waits for the person that isn't asked in this room: other projects that ask or
 * have paused, and then what only the room of all of them tells of.
 */
export function waitingOutside(
  { snapshot, settingUp, elsewhere }: Everything,
  room: Room,
  asks: readonly LiveNeed[],
): WaitingPlace[] {
  if (room.projectId === null) return [];
  const paused = new Set(
    pausedOf(snapshot.projects)
      .filter(waitsForPerson)
      .map((p) => p.id),
  );
  const others = [...snapshot.projects, ...settingUp].filter((p) => p.id !== room.projectId);
  const places: WaitingPlace[] = others
    .filter((p) => paused.has(p.id) || asks.some((n) => n.projectId === p.id && !n.unsure))
    .map(({ id, name }) => ({ id, name }));
  const isElsewhere =
    elsewhere.some((i) => i.projectId !== room.projectId) ||
    asks.some((n) => n.asker !== null && n.projectId === null);
  return isElsewhere ? [...places, { id: null, name: "Something else" }] : places;
}
