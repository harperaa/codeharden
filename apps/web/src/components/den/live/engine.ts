import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import { createEmitter } from "../model/emitter";
import { emptyState } from "../model/empty-state";
import type {
  ActivityKind,
  Addressee,
  DenEngine,
  DenMessage,
  DenOption,
  DenState,
} from "../model/engine";
import {
  asksForNewProject,
  asksToResume,
  asksToSee,
  asksToStop,
  asksToStopAll,
  stopChoice,
} from "../model/phrases";
import type { Room } from "../model/room";
import { SETTLED } from "../model/typed";
import type { ActWords } from "./act-words";
import { asksOf } from "./asks";
import { Beginning } from "./beginning";
import { Conversation } from "./conversation";
import { Doing } from "./doing";
import { factsOf, holdPlaces } from "./facts";
import type { LiveNeed, SettlingCall } from "./needs";
import { type Heard, News } from "./news";
import { Picture } from "./picture";
import type { Chat, LiveActions, LiveData } from "./ports";
import { Questions } from "./questions";
import { reasonFor } from "./reach";
import { inRoom, type WaitingPlace, waitingOutside } from "./scope";
import { Stopping } from "./stopping";
import { runningTurn, spokenIn } from "./transcript";

/** A conversation whose last words are older than this opens with how things stand now. */
const STALE_MS = 60 * 60_000;
/** The same for a room one comes back to. */
const AWAY_MS = 10 * 60_000;

/**
 * One room of the Den (`rooms.ts`): CodeDen's real data about one project, or about all of them,
 * behind the interface the worlds draw from (§13). It keeps up while another room is shown, so
 * whoever comes back finds what is true now.
 */
export class LiveEngine implements DenEngine {
  readonly state: DenState = emptyState();
  private readonly emitter = createEmitter();
  private readonly talk = new Conversation(this.state, this.emitter, () => this.now());
  private readonly picture = new Picture(this.state, this.emitter);
  private readonly doing = new Doing();
  private readonly stopping: Stopping;
  private readonly questions: Questions;
  /** A project that is only being named; null in every other room. */
  private readonly beginning: Beginning | null;
  private data: LiveData | null = null;
  private chatId: string | null = null;
  /** Whether what was said before this room was entered is all here. */
  private hasLoaded = false;
  private hasOpened = false;
  /** They have just come in: words older than this say nothing about now. Null once welcomed. */
  private arrival: number | null = null;
  /** Whether the room is the one on screen, whether anybody was in it, and has left again. */
  private isShown = false;
  isEntered = false;
  hasBeenLeft = false;
  /** What the Den said when somebody came in, for as long as it is the last thing said. */
  private opening: DenMessage | null = null;
  private readonly news = new News(
    this.talk,
    this.state,
    () => this.now(),
    () => (this.data ? inRoom(this.data.snapshot, this.room).projects : []),
  );
  /** Where else something waits for the person. */
  waitingElsewhere: readonly WaitingPlace[] = [];
  /** Whoever one talks to is in a turn that is for the person. */
  private inTurn = false;
  /** Something changed while nobody could see it: shown as it is when they come back. */
  private missed = false;
  /** They are back, and the snapshot that says what happened meanwhile hasn't come (`useDen`). */
  private catchingUp = false;
  /** The server's clock less this browser's. */
  private skew = 0;
  private readonly offHidden: () => void;

  constructor(
    private readonly actions: LiveActions,
    readonly room: Room,
    /** What to say where one comes in, such as "This is Loam"; null greets instead. */
    private readonly opener: () => string | null,
  ) {
    this.stopping = new Stopping(this.talk, this.state, room, this.news.heeding(actions), {
      now: this.now,
      projects: () => this.data?.snapshot.projects ?? [],
      settle: () => this.settle(),
    });
    this.questions = new Questions(this.talk, {
      picture: this.picture,
      actions,
      now: this.now,
      isInTurn: () => this.inTurn,
      settle: () => this.settle(),
      read: () => this.goOn(),
      undone: (message, error) => this.undone(message, error),
    });
    this.beginning = room.isNew
      ? new Beginning(this.talk, this.questions.queue, actions, {
          changed: () => {
            if (this.data) this.takeFacts(this.data);
            this.questions.askNext();
            this.settle();
          },
          undone: (message, error) => this.undone(message, error),
        })
      : null;
    this.offHidden = onPageHidden(() => this.lookedAt());
  }

  on: DenEngine["on"] = (name, listen) => this.emitter.on(name, listen);
  subscribe: DenEngine["subscribe"] = (listen) => this.emitter.subscribe(listen);
  now = () => Date.now() + this.skew;
  work = (id: string) => this.picture.work(id);
  loadEarlier = () => this.actions.loadEarlier();
  recall = (needId: string) => this.questions.recall(needId);

  /** Finds the message of words said to the tutorial's guide (`tutorial/guided-engine.ts`). */
  saidElsewhere: ((itemId: string) => string | null) | null = null;

  /** Adds the ways on that the tutorial's guide has from a question about its work. */
  set waysOn(more: ((need: LiveNeed) => DenOption[]) | null) {
    this.questions.queue.waysOn = more;
  }

  destroy(): void {
    this.offHidden();
    this.questions.destroy();
    this.emitter.clear();
  }

  // ---- coming and going ----------------------------------------------------------------------

  /** Another room is shown from now on. What is open here stays open, except how to stop. */
  leave(): void {
    this.isShown = false;
    this.hasBeenLeft = true;
    this.hasLoaded = false;
    this.arrival = null;
    this.stopping.dismiss();
  }

  /** The person is here now. Whoever calls this shows the state as it is (`reset`). */
  enter(): void {
    this.isShown = this.isEntered = true;
    this.missed = false;
    this.arrival = this.hasOpened ? AWAY_MS : STALE_MS;
    if (this.hasLoaded) this.welcome();
    this.goOn();
  }

  /** How things stand, unless something else is more to the point: a question, or a fresh reply. */
  private welcome(): void {
    const { data, arrival } = this;
    this.arrival = null;
    if (!data || arrival === null || this.room.isNew) return;
    this.hasOpened = true;
    this.state.now = this.now();
    const last = this.talk.messages.at(-1);
    const isFresh = last !== undefined && last !== this.opening && this.now() - last.at < arrival;
    if (isFresh || this.isBusy || this.talk.asking("need") || this.state.projects.length === 0)
      return;
    if (last && last === this.opening) this.talk.takeBack(last);
    this.news.open(this.heard(data), this.opener() ?? undefined);
    this.opening = this.talk.messages.at(-1) ?? null;
  }

  // ---- what the server says ------------------------------------------------------------------

  /** Takes in the server's side as it is now, and tells the world what changed. */
  update(data: LiveData): void {
    const was = this.data;
    // After being cut off, what is shown may be old until the first snapshot from then on; and the
    // past isn't played with it: the world shows what is true now.
    const cutOff = this.state.offline;
    const isNewer = data.snapshot !== was?.snapshot;
    const back = cutOff && !data.offline && isNewer;
    const unseen = pageHidden() || !this.isShown;
    const late = this.catchingUp && !unseen && isNewer;
    if (late) this.catchingUp = false;
    // What was said before the chat was here isn't said just now.
    const isSameChat = was?.chat.sessionId === data.chat.sessionId;
    if (isSameChat && was?.chat.isLoaded && !data.chat.isLoaded) this.hasLoaded = false;
    const isLoading = data.chat.isLoaded && !this.hasLoaded;
    if (isLoading) this.hasLoaded = true;
    const take = () => {
      const known = this.talk.known;
      this.followChat(data.chat);
      if (this.talk.known !== known || this.isNews(data)) this.takeFacts(data);
      this.data = data;
      if (isLoading) this.welcome();
      this.proceed();
    };
    this.doing.follow(data.atWork, this.now());
    this.state.partner = this.partnerIn(data);
    this.state.offline = data.offline || (cutOff && !back);
    if (was === null || cutOff || unseen || late || isLoading) {
      const changed = this.emitter.silently(take);
      if (unseen) this.missed ||= changed;
      else if (changed && was !== null) this.emitter.emit("reset", {});
    } else take();
    this.settle();
  }

  private partnerIn({ snapshot, settingUp }: LiveData): string {
    const { projectId, isNew } = this.room;
    if (projectId === null) return isNew ? "the Den" : "the orchestrator";
    const name = [...snapshot.projects, ...settingUp].find((p) => p.id === projectId)?.name;
    return name ? `the project manager of ${name}` : "the project manager";
  }

  private isNews(data: LiveData): boolean {
    const { data: was } = this;
    return (
      was?.snapshot !== data.snapshot ||
      was.requests !== data.requests ||
      was.specs !== data.specs ||
      was.managers !== data.managers ||
      was.elsewhere !== data.elsewhere ||
      was.orchestratorId !== data.orchestratorId ||
      was.chat.sessionId !== data.chat.sessionId
    );
  }

  private followChat({ sessionId, transcript, queued }: Chat): void {
    if (sessionId !== this.chatId) {
      const isReplaced = this.chatId !== null;
      this.chatId = sessionId;
      this.inTurn = false;
      if (isReplaced) {
        this.talk.clear();
        this.emitter.emit("reset", {});
      }
    }
    const { projectId } = this.room;
    this.state.earlier = (transcript?.earlierTurns ?? 0) > 0;
    this.inTurn = runningTurn(transcript)?.isFor === "person";
    if (!transcript) return;
    const page = projectId ? `/projects/${projectId}/pm` : "/orchestrator";
    this.talk.follow(spokenIn(transcript, this.state.partner, page));
    const own = queued?.filter((m) => m.from === "user") ?? [];
    this.talk.await(own.map((m) => ({ text: m.input.text, at: Date.parse(m.createdAt) })));
  }

  private takeFacts(data: LiveData): void {
    const { snapshot } = data;
    const { room } = this;
    const shown = inRoom(snapshot, room);
    const isStoppedHere = this.stopping.isUnderway;
    if (snapshot !== this.data?.snapshot) {
      this.skew = Date.parse(snapshot.now) - Date.now();
      this.stopping.seen();
    }
    const asks = asksOf(data, this.chatId);
    const { queue } = this.questions;
    const here = new Set<string | null>(shown.items.map((i) => i.id));
    // Only what belongs to the room is asked in it, and what whoever one talks to there asks.
    const isAskedHere = (need: LiveNeed) =>
      room.projectId === null || need.asker === null || need.projectId === room.projectId;
    const needs = this.beginning
      ? this.beginning.needs
      : asks.all.filter(isAskedHere).map((n) => (here.has(n.workId) ? n : { ...n, workId: null }));
    queue.replace(needs, this.now());
    this.waitingElsewhere = waitingOutside(data, room, asks.all);
    // An answer given here counts at once; the server's snapshot follows.
    const ofWork = new Map([...asks.ofWork].filter(([, n]) => queue.find(n.id)));
    const was = this.picture.facts;
    const next = holdPlaces(
      was,
      factsOf(shown, {
        needs: ofWork,
        messageOf: ({ sessionId, itemId }) =>
          sessionId === this.chatId
            ? (this.talk.shownFor(itemId)?.id ?? null)
            : (this.saidElsewhere?.(itemId) ?? null),
      }),
    );
    this.picture.take(next, queue.waiting.length);
    this.stopping.follow(next, isStoppedHere);
  }

  /** A tool call of an agent, as it happens; `isNew`: not only more about the last one. */
  activity(
    sessionId: string,
    act: ActWords & { kind: ActivityKind; weight: number },
    isNew: boolean,
  ): void {
    this.doing.heard(sessionId, act);
    this.picture.activity(sessionId, act, isNew);
    this.settle();
  }

  /** What the person said never got to whoever it was for: they have the words again. */
  unsent(text: string): boolean {
    const message = this.talk.onItsWay(text);
    if (!message) return false;
    this.talk.takeBack(message);
    this.emitter.emit("reset", {});
    this.settle();
    return true;
  }

  // ---- what is said and asked ----------------------------------------------------------------

  /** Something is on its way to the person, or still being read. */
  private get isBusy(): boolean {
    return this.inTurn || this.talk.underway || this.questions.isReading;
  }

  private heard({ elsewhere, stuck }: LiveData): Heard {
    const { projectId } = this.room;
    return {
      elsewhere: projectId ? elsewhere.filter((i) => i.projectId === projectId) : elsewhere,
      isStuck: this.state.projects.some((p) => stuck.has(p.id)),
    };
  }

  /** What is new, and the next question: each once the person can take it in. */
  private proceed(): void {
    const { data } = this;
    const isFree = !this.isBusy && !this.talk.asking("need") && !this.talk.asking("stop");
    if (data && isFree && this.hasOpened) this.news.tell(this.heard(data));
    // A question comes after what was said before it, so that has to be here first.
    if (this.hasLoaded || this.beginning) this.questions.askNext();
  }
  private goOn(): void {
    this.proceed();
    this.settle();
  }

  /**
   * What was said didn't get through: the conversation and the work are as they were before, and
   * the world gives the words back to the person with the reason.
   */
  private undone(message: DenMessage, error: unknown): Error {
    this.emitter.silently(() => {
      this.talk.takeBack(message);
      if (this.data) this.takeFacts(this.data);
    });
    this.emitter.emit("reset", {});
    this.settle();
    return reasonFor(error);
  }

  async choose(needId: string, optionId: string): Promise<void> {
    if (this.beginning?.isAbout(needId)) return this.beginning.choose(optionId);
    if (this.talk.asking("stop")?.need?.id !== needId)
      return this.questions.choose(needId, optionId);
    if (optionId === "drain" || optionId === "now") await this.stop(optionId);
  }

  /** Whether a question still waits for an answer, also one that is on its way. */
  isOpen = (needId: string): boolean => this.questions.queue.isOpen(needId);

  /** An answer given in the Den's window. `said`: what the person said by it, for the conversation. */
  async decide(needId: string, call: SettlingCall, said: string): Promise<void> {
    this.stopping.dismiss();
    await this.questions.decide(needId, call, said);
  }

  // ---- stopping and starting -----------------------------------------------------------------

  askStop = (): void => this.stopping.ask();
  stop = (how: "drain" | "now"): Promise<void> => this.stopping.stop(how);
  resume = (): Promise<void> => this.stopping.resume();

  // ---- what the person types -----------------------------------------------------------------

  /** What the words mean, in this order (`docs/DESIGN.md` §13.1). */
  async send(raw: string, to: Addressee): Promise<void> {
    const text = raw.trim();
    if (!text) return;
    const needId = to === "orchestrator" ? null : to.need;
    // "Stop" is always the factory's, whatever is open and whoever it was said to: they are asked
    // how, and an agent's option of that name can still be pressed.
    const stop = this.talk.asking("stop");
    const isForStop = stop?.need?.id === needId;
    const how = stop && (isForStop || asksToStop(text)) ? stopChoice(text, isForStop) : null;
    if (how) return this.stopping.stop(how, text, asksToStopAll(text));
    if (asksToStop(text)) {
      this.stopping.dismiss();
      this.talk.hear(text);
      return this.stopping.ask(asksToStopAll(text));
    }
    const need = needId === null || isForStop ? undefined : this.questions.queue.find(needId);
    if (needId !== null && !isForStop && !need) throw new Error(SETTLED);
    const own = need && this.questions.picks(need, text);
    if (own) return this.pick(own);
    // Words that a question takes as they are never mean the Den itself.
    if (!need?.freeText || this.beginning) {
      const places = [...(this.data?.snapshot.projects ?? []), ...(this.data?.settingUp ?? [])];
      const wanted = asksToSee(text, places);
      if (wanted !== undefined) return this.actions.show(wanted);
      if (asksForNewProject(text) && !this.beginning) return this.actions.startNew();
    }
    if (this.beginning) return this.beginning.say(text);
    if (this.stopping.canResume && asksToResume(text)) {
      this.talk.hear(text);
      return this.resume();
    }
    this.stopping.dismiss();
    if (need && (await this.questions.write(need, text))) return;
    // Whoever waits for an answer hears nothing else, so what is said to them is that answer.
    const { theirs } = this.questions;
    if (theirs && (await this.questions.write(theirs, text))) return;
    if (theirs) this.note("That has to wait until you have answered what I asked.");
    await this.tell(text);
  }

  /** Gives an answer, which also closes an open question about stopping. */
  private pick(give: () => Promise<void>): Promise<void> {
    this.stopping.dismiss();
    return give();
  }

  /** Says something in the chat. Rejects when it doesn't get through, and takes it back. */
  async tell(text: string): Promise<void> {
    const message = this.talk.hear(text, { sent: true });
    this.settle();
    try {
      await this.actions.send(text, this.room);
    } catch (error) {
      throw this.undone(message, error);
    }
  }

  /** The Den says something by itself, such as why another world is shown. */
  note(text: string): void {
    this.talk.say(text);
    this.settle();
  }

  // ---- telling whoever renders ---------------------------------------------------------------

  /** The page was hidden or is seen again. */
  private lookedAt(): void {
    if (pageHidden()) return;
    this.catchingUp = true;
    if (!this.isShown) return;
    if (this.missed) {
      this.missed = false;
      this.emitter.emit("reset", {});
    }
    this.goOn();
  }

  private settle(): void {
    const { state, data, talk, room } = this;
    state.now = this.now();
    state.speaking = talk.underway || this.inTurn;
    const { sentAt } = talk;
    state.doing =
      this.beginning?.doing ??
      (data && !state.offline ? this.doing.now(data, { room, sentAt, works: state.works }) : null);
    this.emitter.changed();
  }
}
