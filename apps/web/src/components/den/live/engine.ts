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
import { asksToResume, asksToStop, stopChoice } from "../model/phrases";
import { ASKED_AGAIN, SETTLED } from "../model/typed";
import { asksOf } from "./asks";
import { Conversation } from "./conversation";
import { drainedOut, type Facts, factsOf, holdPlaces } from "./facts";
import { Switches } from "./kill-switch";
import { type LiveNeed, STOP_LABELS, stopNeed } from "./needs";
import { News } from "./news";
import { Picture } from "./picture";
import type { LiveActions, LiveData } from "./ports";
import { Questions } from "./questions";
import { reasonFor } from "./reach";
import { CUT_SHORT, DRAINED, type Said, STOPPING } from "./sayings";
import { isSpeaking, spokenIn } from "./transcript";

/** A conversation whose last words are older than this opens with how things stand now. */
const STALE_MS = 60 * 60_000;

/** CodeDen's real data behind the interface the worlds draw from (§13). */
export class LiveEngine implements DenEngine {
  readonly state: DenState = emptyState();
  private readonly emitter = createEmitter();
  private readonly talk = new Conversation(this.state, this.emitter, () => this.now());
  private readonly picture = new Picture(this.state, this.emitter);
  private readonly switches: Switches;
  private readonly questions: Questions;
  private data: LiveData | null = null;
  private orchestratorId: string | null = null;
  private readonly news = new News(this.talk, this.state, () => this.now());
  /** The factories as they were last seen finishing their work before they stop. */
  private drain: Facts | null = null;
  private inTurn = false;
  /** Something changed while nobody could see it: shown as it is when they come back. */
  private missed = false;
  /** They are back, and the snapshot that says what happened meanwhile hasn't come (`useDen`). */
  private catchingUp = false;
  /** The server's clock less this browser's. */
  private skew = 0;
  private readonly offHidden: () => void;

  constructor(private readonly actions: LiveActions) {
    this.switches = new Switches(this.news.heeding(actions), (said) => this.tellSwitched(said));
    this.questions = new Questions(this.talk, {
      picture: this.picture,
      actions,
      now: this.now,
      isInTurn: () => this.inTurn,
      settle: () => this.settle(),
      undone: (message, error) => this.undone(message, error),
    });
    this.offHidden = onPageHidden(() => this.lookedAt());
  }

  on: DenEngine["on"] = (name, listen) => this.emitter.on(name, listen);
  subscribe: DenEngine["subscribe"] = (listen) => this.emitter.subscribe(listen);
  now = () => Date.now() + this.skew;
  work = (id: string) => this.picture.work(id);
  loadEarlier = () => this.actions.loadEarlier();

  /** Finds the message of words said to the tutorial's guide (`tutorial/guided-engine.ts`). */
  saidElsewhere: ((itemId: string) => string | null) | null = null;

  /** Adds the ways on that the tutorial's guide has from a question about its work. */
  set waysOn(more: ((need: LiveNeed) => DenOption[]) | null) {
    this.questions.queue.waysOn = more;
  }

  /** Nobody listens any more. */
  destroyed = false;
  destroy(): void {
    this.destroyed = true;
    this.offHidden();
    this.emitter.clear();
  }

  // ---- what the server says ------------------------------------------------------------------

  /** Takes in the server's side as it is now, and tells the world what changed. */
  update(data: LiveData): void {
    const first = this.data === null;
    // After being cut off, what is shown may be old until the first snapshot from then on; and the
    // past isn't played with it: the world shows what is true now.
    const cutOff = this.state.offline;
    const back = cutOff && !data.offline && data.snapshot !== this.data?.snapshot;
    const unseen = pageHidden();
    const late = this.catchingUp && !unseen && data.snapshot !== this.data?.snapshot;
    if (late) this.catchingUp = false;
    const take = () => {
      const known = this.talk.known;
      this.followChat(data);
      // While the orchestrator writes, only the conversation changes.
      if (this.talk.known !== known || this.isNews(data)) this.takeFacts(data);
      this.data = data;
      if (first) this.openWith(data);
      this.news.tell(data);
      this.questions.askNext();
    };
    this.state.offline = data.offline || (cutOff && !back);
    if (first || cutOff || unseen || late) {
      const changed = this.emitter.silently(take);
      if (unseen) this.missed ||= changed;
      else if (changed && !first) this.emitter.emit("reset", {});
    } else take();
    this.settle();
  }

  private isNews(data: LiveData): boolean {
    const { data: was } = this;
    return (
      was?.snapshot !== data.snapshot ||
      was.requests !== data.requests ||
      was.specs !== data.specs ||
      was.managers !== data.managers ||
      was.orchestratorId !== data.orchestratorId
    );
  }

  private followChat({ transcript, orchestratorId }: LiveData): void {
    if (orchestratorId !== this.orchestratorId) {
      const replaced = this.orchestratorId !== null;
      this.orchestratorId = orchestratorId;
      if (replaced) {
        this.talk.clear();
        this.emitter.emit("reset", {});
      }
    }
    if (!transcript) return;
    this.inTurn = isSpeaking(transcript);
    this.talk.follow(spokenIn(transcript));
    this.state.earlier = transcript.earlierTurns > 0;
  }

  private takeFacts(data: LiveData): void {
    const { snapshot } = data;
    const isStoppedHere = this.switches.asked === "stop";
    if (snapshot !== this.data?.snapshot) {
      this.skew = Date.parse(snapshot.now) - Date.now();
      this.switches.seen();
    }
    const asks = asksOf(data);
    const { queue } = this.questions;
    queue.replace(asks.all, this.now());
    // An answer given here counts at once; the server's snapshot follows.
    const needs = new Map([...asks.ofWork].filter(([, n]) => queue.find(n.id)));
    const was = this.picture.facts;
    const next = holdPlaces(
      was,
      factsOf(snapshot, {
        needs,
        messageOf: ({ sessionId, itemId }) =>
          sessionId === this.orchestratorId
            ? (this.talk.shownFor(itemId)?.id ?? null)
            : (this.saidElsewhere?.(itemId) ?? null),
      }),
    );
    this.picture.take(next, queue.waiting.length);
    if (next.draining) this.drain = next;
    if (!this.drain || next.draining) return;
    // Told once the last agent has stopped, or not at all when it was called off.
    if (next.stopped) {
      if (drainedOut(this.drain, next)) this.talk.say(DRAINED);
      // What stopped it from here says so itself.
      else if (!isStoppedHere) this.talk.say(CUT_SHORT);
    } else if (next.projects.every((p) => p.loopState === "stopped") && !isStoppedHere) return;
    this.drain = null;
  }

  /** A tool call of the agent on a piece of work, as it happens. */
  activity(sessionId: string, act: { kind: ActivityKind; label: string; weight: number }): void {
    if (this.picture.activity(sessionId, act)) this.settle();
  }

  /** The first words, when the last ones are from a while ago: how things stand. */
  private openWith(data: LiveData): void {
    this.state.now = this.now();
    const last = this.talk.messages.at(-1);
    const fresh = last !== undefined && this.now() - last.at < STALE_MS;
    if (fresh || this.inTurn || data.snapshot.projects.length === 0) return;
    this.news.open(data);
  }

  // ---- what waits on the person --------------------------------------------------------------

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
    if (this.talk.asking("stop")?.need?.id !== needId)
      return this.questions.choose(needId, optionId);
    if (optionId === "drain" || optionId === "now") await this.stop(optionId);
  }

  // ---- stopping and starting -----------------------------------------------------------------

  askStop(): void {
    if (this.talk.asking("stop")) return;
    // Only when that is sure: a picture that may be old never keeps anyone from stopping.
    const { stopped, offline } = this.state;
    if (stopped && !offline && this.switches.asked !== "go") {
      this.talk.say(
        "It's already stopped. Say go when you want it to carry on. If you stopped it in the full app, start it there.",
      );
      this.settle();
      return;
    }
    const need = stopNeed(this.state.today.inFlight, `stop-${this.now()}`);
    this.talk.say(need.question, need);
    this.settle();
  }

  async stop(how: "drain" | "now", said?: string): Promise<void> {
    const label = STOP_LABELS[how];
    const asked = this.talk.asking("stop");
    if (asked) {
      this.talk.hear(said ?? label);
      this.talk.answered(asked, label);
    }
    const { offline, today, projects } = this.state;
    const isWorking = today.working > 0 || projects.some((p) => p.scout !== null);
    // Ending the agents takes some seconds, and nobody should wonder whether they were heard.
    if (how === "now" && isWorking && !offline && this.switches.asked !== "stop")
      this.talk.say(STOPPING);
    this.settle();
    await this.switches.stop(how);
  }

  async resume(): Promise<void> {
    this.dismissStop();
    this.settle();
    await this.switches.resume();
  }

  /** What came of the switches. A stop question that is open meanwhile stays the last thing said. */
  private tellSwitched(said: Said): void {
    const open = this.talk.asking("stop");
    this.talk.point(said);
    if (open?.need) {
      this.talk.answered(open, ASKED_AGAIN);
      this.talk.say(open.text, open.need);
    }
    this.settle();
  }

  /** Whether "go" has something to start: a stop that holds, or one that is on its way. */
  private get canResume(): boolean {
    const { stopped, draining, projects } = this.state;
    return (
      stopped || draining || this.switches.asked === "stop" || projects.some((p) => p.stoppedInDen)
    );
  }

  /** Anything but an answer closes the question, so a later "now" can never stop the factory. */
  private dismissStop(): void {
    const asked = this.talk.asking("stop");
    if (asked) this.talk.answered(asked, "Carry on");
  }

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
    if (how) return this.stop(how, text);
    if (asksToStop(text)) {
      this.dismissStop();
      this.talk.hear(text);
      return this.askStop();
    }
    const need = needId === null || isForStop ? undefined : this.questions.queue.find(needId);
    if (needId !== null && !isForStop && !need) throw new Error(SETTLED);
    const own = need && this.questions.picks(need, text);
    if (own) return this.pick(own);
    if (this.canResume && asksToResume(text)) {
      this.talk.hear(text);
      return this.resume();
    }
    this.dismissStop();
    if (need && (await this.questions.write(need, text))) return;
    await this.tell(text);
  }

  /** Gives an answer, which also closes an open question about stopping. */
  private pick(give: () => Promise<void>): Promise<void> {
    this.dismissStop();
    return give();
  }

  private async tell(text: string): Promise<void> {
    const message = this.talk.hear(text, { sent: true });
    this.settle();
    try {
      await this.actions.send(text);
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
    if (!this.missed) return;
    this.missed = false;
    this.emitter.emit("reset", {});
    this.settle();
  }

  private settle(): void {
    const { state } = this;
    state.now = this.now();
    state.speaking = this.talk.underway || this.inTurn;
    this.emitter.changed();
  }
}
