import { createEmitter } from "../model/emitter";
import type {
  ActivityKind,
  Addressee,
  DenEngine,
  DenEventName,
  DenOption,
  DenState,
} from "../model/engine";
import { projectRoom, type Room } from "../model/room";
import type { ActWords } from "./act-words";
import { LiveEngine } from "./engine";
import type { LiveNeed, SettlingCall } from "./needs";
import type { Chat, Everything, LiveActions } from "./ports";
import type { WaitingPlace } from "./scope";

const EVENTS = [
  "reset",
  "message",
  "delta",
  "said",
  "answered",
  "earlier",
  "filed",
  "step",
  "activity",
  "needs",
  "settled",
  "failed",
  "shipped",
  "dropped",
  "scout",
  "found",
  "factory",
  "draining",
  "stopped",
  "resumed",
] as const satisfies readonly DenEventName[];

type Act = ActWords & { kind: ActivityKind; weight: number };

const NOBODY: Chat = { sessionId: null, transcript: undefined, isLoaded: false, queued: undefined };

/**
 * The Den's engine: one room for each project, one for all of them, and one for each new project
 * that is being named, of which one is shown (§13.1). A world holds on to this one object, so going
 * to another project changes what it draws and nothing else: a single `reset`. The rooms that
 * aren't shown keep up, and nothing of theirs is ever heard here.
 */
export class Rooms implements DenEngine {
  readonly state: DenState;
  private readonly emitter = createEmitter();
  private readonly rooms = new Map<string, LiveEngine>();
  private readonly chats = new Map<LiveEngine, Chat>();
  private shown: LiveEngine;
  private everything: Everything | null = null;
  /** What each agent did last, for a room one enters for the first time. */
  private readonly acts = new Map<string, Act>();
  private guideKnows: ((itemId: string) => string | null) | null = null;
  private guideWays: ((need: LiveNeed) => DenOption[]) | null = null;

  constructor(
    private readonly actions: LiveActions,
    first: Room,
  ) {
    this.shown = this.enterable(first);
    this.state = new Proxy({} as DenState, {
      get: (_, field: keyof DenState) => this.shown.state[field],
    });
  }

  on: DenEngine["on"] = (name, listen) => this.emitter.on(name, listen);
  subscribe: DenEngine["subscribe"] = (listen) => this.emitter.subscribe(listen);

  /** Nobody listens any more. */
  destroyed = false;
  destroy(): void {
    this.destroyed = true;
    for (const engine of this.rooms.values()) engine.destroy();
    this.emitter.clear();
  }

  /** The room, made when somebody goes there first. */
  private enterable(room: Room): LiveEngine {
    const known = this.rooms.get(room.key);
    if (known) return known;
    const isFirst = this.rooms.size === 0;
    const engine = new LiveEngine(this.actions, room, () =>
      isFirst && !engine.hasBeenLeft ? null : this.nameOf(room),
    );
    engine.saidElsewhere = this.guideKnows;
    engine.waysOn = this.guideWays;
    this.rooms.set(room.key, engine);
    const isShown = () => this.shown === engine;
    for (const name of EVENTS)
      engine.on(name, (event) => {
        if (isShown()) this.emitter.emit(name, event as never);
      });
    engine.subscribe(() => {
      if (isShown()) this.emitter.changed();
    });
    return engine;
  }

  private nameOf({ projectId }: Room): string {
    const project = this.everything?.snapshot.projects.find((p) => p.id === projectId);
    return project ? `This is ${project.name}` : "These are all your factories";
  }

  // ---- what the server says ------------------------------------------------------------------

  /** Takes in everything as it is now, and shows `room`, whose chat is `chat`. */
  update(everything: Everything, room: Room, chat: Chat): void {
    const engine = this.enterable(room);
    const isAnother = engine !== this.shown;
    const isNews = everything !== this.everything;
    this.everything = everything;
    this.chats.set(engine, chat);
    if (isAnother) this.shown.leave();
    for (const other of this.rooms.values())
      if (other !== engine && isNews)
        // Nobody reads along in its chat, so what is known of that may be old.
        other.update({
          ...everything,
          chat: { ...(this.chats.get(other) ?? NOBODY), isLoaded: false },
        });
    if (isNews)
      for (const id of this.acts.keys())
        if (!everything.atWork.some((a) => a.sessionId === id)) this.acts.delete(id);
    const enter = () => {
      engine.update({ ...everything, chat });
      if (!engine.isEntered) for (const [id, act] of this.acts) engine.activity(id, act, false);
      engine.enter();
    };
    if (isAnother) {
      enter();
      const was = this.shown;
      this.shown = engine;
      if (was.room.isNew) this.close(was);
      this.emitter.emit("reset", {});
      this.emitter.changed();
      return;
    }
    if (engine.isEntered) engine.update({ ...everything, chat });
    // The first room of the visit.
    else enter();
  }

  private close(engine: LiveEngine): void {
    engine.destroy();
    this.rooms.delete(engine.room.key);
    this.chats.delete(engine);
  }

  /** What an agent does: every room that shows its work hears of it. */
  activity(sessionId: string, act: Act, isNew: boolean): void {
    this.acts.set(sessionId, act);
    for (const engine of this.rooms.values()) engine.activity(sessionId, act, isNew);
  }

  /** The first words in the room of a project that has just been made. Rejects like `send`. */
  begin(projectId: string, idea: string): Promise<void> {
    return this.enterable(projectRoom(projectId)).tell(idea);
  }

  /** What a draft for that project belongs to, whether or not it is shown (`room`). */
  roomOf(projectId: string): object {
    return this.enterable(projectRoom(projectId));
  }

  // ---- the room that is shown ----------------------------------------------------------------

  /** What a draft belongs to: another object in another room. */
  get room(): object {
    return this.shown;
  }
  /** Where else something waits for the person. */
  get waitingElsewhere(): readonly WaitingPlace[] {
    return this.shown.waitingElsewhere;
  }

  now = () => this.shown.now();
  work = (id: string) => this.shown.work(id);
  loadEarlier = () => this.shown.loadEarlier();
  recall = (needId: string) => this.shown.recall(needId);
  send = (text: string, to: Addressee) => this.shown.send(text, to);
  choose = (needId: string, optionId: string) => this.shown.choose(needId, optionId);
  askStop = () => this.shown.askStop();
  stop = (how: "drain" | "now") => this.shown.stop(how);
  resume = () => this.shown.resume();
  note = (text: string) => this.shown.note(text);
  unsent = (text: string) => this.shown.unsent(text);

  // ---- questions, wherever they were asked -----------------------------------------------------

  private askedIn(needId: string): LiveEngine {
    if (this.shown.isOpen(needId)) return this.shown;
    return [...this.rooms.values()].find((engine) => engine.isOpen(needId)) ?? this.shown;
  }
  isOpen = (needId: string): boolean => this.askedIn(needId).isOpen(needId);

  /** An answer given in the Den's window, which may be about a project one has left meanwhile. */
  decide = (needId: string, call: SettlingCall, said: string): Promise<void> =>
    this.askedIn(needId).decide(needId, call, said);

  // ---- the tutorial's guide ------------------------------------------------------------------

  set saidElsewhere(find: ((itemId: string) => string | null) | null) {
    this.guideKnows = find;
    for (const engine of this.rooms.values()) engine.saidElsewhere = find;
  }
  set waysOn(more: ((need: LiveNeed) => DenOption[]) | null) {
    this.guideWays = more;
    for (const engine of this.rooms.values()) engine.waysOn = more;
  }
}
