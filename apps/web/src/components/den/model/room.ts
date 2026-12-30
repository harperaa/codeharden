/**
 * A room of the Den: one conversation, and the factories it is about. Each has its own, so nothing
 * of one project is ever said, asked or stopped in another (§13.1).
 */
export interface Room {
  key: string;
  /** The one project it is about, whose manager one talks to; null: another kind of room. */
  projectId: string | null;
  /** A project that is only being named: nobody is there to talk to yet. */
  isNew: boolean;
}

/** Every factory at once, with the orchestrator. */
export const ALL: Room = { key: "all", projectId: null, isNew: false };

export const projectRoom = (projectId: string): Room => ({
  key: `project:${projectId}`,
  projectId,
  isNew: false,
});
/** `since`: when it was begun, so each new project gets a room of its own. */
export const newRoom = (since: number): Room => ({
  key: `new:${since}`,
  projectId: null,
  isNew: true,
});
