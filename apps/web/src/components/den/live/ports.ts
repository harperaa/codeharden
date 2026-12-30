import type { DenSnapshot, InboxItem, QueuedMessage } from "@codeden/contracts";
import type { TranscriptState } from "@/lib/transcript/reducer";
import type { Room } from "../model/room";
import type { AtWork } from "./doing";
import type { DenPage, LiveNeed, OpenRequest, OpenSpec, SettlingCall } from "./needs";
import type { ResumeResult, StopResult } from "./sayings";

/** What goes in and out of the rooms (`rooms.ts`, `engine.ts`); the hook passes the real ones. */

/** What a room does to the outside world. */
export interface LiveActions {
  /** To whoever one talks to in the room; the first message starts them. */
  send(text: string, room: Room): Promise<void>;
  /** An answer, by the same calls as the full app's cards. */
  call(call: SettlingCall): Promise<void>;
  /**
   * The kill switch of every factory project, or of the one that is given, and back. Neither
   * throws: what failed is in the result.
   */
  stop(how: "drain" | "now", projectId: string | null): Promise<StopResult>;
  resume(projectId: string | null): Promise<ResumeResult>;
  /** Goes to one project, or to all of them. */
  show(projectId: string | null): void;
  /** Begins with a new project, in a room of its own; and back from there. */
  startNew(): void;
  leaveNew(): void;
  /** Creates it, goes there, and passes on what it is to be, in the person's own words. */
  makeProject(name: string, idea: string): Promise<void>;
  /** Shows it in the Den's window, for the question it belongs to. */
  open(page: DenPage, need: LiveNeed): void;
  loadEarlier(): void;
  /** Something was settled here: read the snapshot again. */
  refresh(): void;
}

/** Everything the server has said, as of now: the same for every room. */
export interface Everything {
  snapshot: DenSnapshot;
  requests: readonly OpenRequest[];
  /** Specs that wait for approval, by item id; `null` when one couldn't be read. */
  specs: ReadonlyMap<string, OpenSpec | null>;
  /**
   * The projects' managers by session, with their project: of the factories, and of the projects
   * that are being set up here.
   */
  managers: ReadonlyMap<string, { projectId: string; name: string }>;
  /** Projects that were started here and are no factory yet. */
  settingUp: readonly { id: string; name: string }[];
  orchestratorId: string | null;
  /** The sessions in a turn right now, of every project, without the orchestrator's. */
  atWork: readonly AtWork[];
  /** What waits for the person and isn't asked in the conversation (`elsewhere.ts`). */
  elsewhere: readonly InboxItem[];
  /** Projects where an agent didn't stop, however CodeDen tried: an open inbox item says so. */
  stuck: ReadonlySet<string>;
  /** No connection, or the snapshot can't be read any more: what is shown may be out of date. */
  offline: boolean;
}

/** The chat of a room. */
export interface Chat {
  /** Null until somebody has said something in it. */
  sessionId: string | null;
  /** Undefined while it loads. */
  transcript: TranscriptState | undefined;
  /** Whether everything that was said until now is here. */
  isLoaded: boolean;
  /** What the person said while a turn ran, and hasn't been read yet; undefined while unknown. */
  queued: readonly QueuedMessage[] | undefined;
}

export interface LiveData extends Everything {
  chat: Chat;
}
