import { type AgentAct, type UiClientMessage, UiServerMessage } from "@codeden/contracts";
import { onPageHidden, pageHidden } from "../page-hidden";
import type { TranscriptWatchMessage } from "./client";

export type ConnectionState = "connecting" | "open" | "closed";

interface Subscription {
  seq: number;
  listener: (msg: UiServerMessage) => void;
}

interface Watch {
  seq: number;
  listeners: Set<(msg: TranscriptWatchMessage) => void>;
}

interface Follower {
  sessionIds: ReadonlySet<string>;
  onActs: (acts: readonly AgentAct[]) => void;
}

const FIRST_DELAY_MS = 500;
const MAX_DELAY_MS = 10_000;
/** After this long without a word from the server it is asked whether it is still there. */
const QUIET_MS = 15_000;
/** It has this long to answer: a computer full of agents can keep it waiting. */
const ANSWER_MS = 20_000;
/** And this long when somebody has just come back, and looks at what may be old. */
const ANSWER_SOON_MS = 5_000;

/**
 * The UI WebSocket (`/ws`, §6). One socket carries the global domain stream (`subscribe`,
 * agent events off), per-session transcript watches (`watch_session`) and what the agents of
 * other sessions do (`watch_activity`). It reconnects with backoff, and at once when the page is
 * shown or the network is back, and resumes from the highest seq seen on every stream. A
 * connection can be gone without the browser noticing (a computer that slept, another network),
 * so a quiet one is asked.
 */
export class RealtimeSocket {
  private ws: WebSocket | undefined;
  private subscription: Subscription | undefined;
  private readonly watches = new Map<string, Watch>();
  private readonly followers = new Set<Follower>();
  private readonly stateListeners = new Set<(s: ConnectionState) => void>();
  private state: ConnectionState = "closed";
  private delay = FIRST_DELAY_MS;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Until the server is asked whether it is there, or until it should have said something. */
  private quiet: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly url: string) {
    onPageHidden(() => {
      if (!pageHidden()) this.lookAgain();
    });
    window.addEventListener("online", () => this.lookAgain());
  }

  subscribe(fromSeq: number, listener: (msg: UiServerMessage) => void): () => void {
    const sub: Subscription = { seq: fromSeq, listener };
    this.subscription = sub;
    this.ensureOpen();
    this.sendSubscribe();
    return () => {
      if (this.subscription !== sub) return;
      this.subscription = undefined;
      this.send({ type: "unsubscribe" });
      this.closeIfIdle();
    };
  }

  watch(
    sessionId: string,
    fromSeq: number,
    listener: (msg: TranscriptWatchMessage) => void,
  ): () => void {
    let watch = this.watches.get(sessionId);
    if (!watch) {
      watch = { seq: fromSeq, listeners: new Set() };
      this.watches.set(sessionId, watch);
      this.ensureOpen();
      this.send({ type: "watch_session", sessionId, fromSeq });
    } else if (fromSeq < watch.seq) {
      // A fresh snapshot older than the live watch: replay from there for this listener too.
      watch.seq = fromSeq;
      this.send({ type: "watch_session", sessionId, fromSeq });
    }
    watch.listeners.add(listener);
    const current = watch;
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size > 0 || this.watches.get(sessionId) !== current) return;
      this.watches.delete(sessionId);
      this.send({ type: "unwatch_session", sessionId });
      this.closeIfIdle();
    };
  }

  /** The server follows one set of sessions for the whole page: everybody's together. */
  watchActivity(sessionIds: readonly string[], onActs: Follower["onActs"]): () => void {
    const follower: Follower = { sessionIds: new Set(sessionIds), onActs };
    this.followers.add(follower);
    this.ensureOpen();
    this.sendFollowed();
    return () => {
      if (!this.followers.delete(follower)) return;
      this.sendFollowed();
      this.closeIfIdle();
    };
  }

  onState(listener: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    for (const l of this.stateListeners) l(state);
  }

  private get isWanted(): boolean {
    return this.subscription !== undefined || this.watches.size > 0 || this.followers.size > 0;
  }

  private ensureOpen(): void {
    if (this.ws || this.timer) return;
    this.connect();
  }

  private connect(): void {
    this.timer = undefined;
    this.setState("connecting");
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.expectWord(ws, ANSWER_MS);
    ws.onopen = () => {
      this.delay = FIRST_DELAY_MS;
      this.sendSubscribe();
      for (const [sessionId, w] of this.watches) {
        this.send({ type: "watch_session", sessionId, fromSeq: w.seq });
      }
      if (this.followers.size > 0) this.sendFollowed();
      this.heard();
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.heard();
      this.onMessage(event.data);
    };
    ws.onclose = () => this.lost(ws);
  }

  /** The connection is gone, whether the browser says so or the server didn't answer. */
  private lost(ws: WebSocket): void {
    if (this.ws !== ws) return;
    this.ws = undefined;
    clearTimeout(this.quiet);
    this.setState("closed");
    if (!this.isWanted) return;
    this.timer = setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(this.delay * 2, MAX_DELAY_MS);
  }

  private heard(): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.ask(ANSWER_MS), QUIET_MS);
  }

  /** Asks whether the server is still there; anything it says within `ms` is an answer. */
  private ask(ms: number): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.send({ type: "ping", id: "there" });
    this.expectWord(this.ws, ms);
  }

  private expectWord(ws: WebSocket, ms: number): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      // Closing one that is dead can take the browser a minute; nobody waits for that.
      ws.close();
      this.lost(ws);
    }, ms);
  }

  /** Somebody is here again, or the network is: no waiting for the next try. */
  private lookAgain(): void {
    if (!this.timer) {
      this.ask(ANSWER_SOON_MS);
      return;
    }
    clearTimeout(this.timer);
    this.delay = FIRST_DELAY_MS;
    this.connect();
  }

  private onMessage(data: unknown): void {
    let raw: unknown;
    try {
      raw = JSON.parse(String(data));
    } catch {
      return;
    }
    const parsed = UiServerMessage.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    switch (msg.type) {
      case "pong":
        return;
      case "hello":
        this.setState("open");
        break;
      case "events": {
        const sub = this.subscription;
        if (sub) for (const e of msg.events) sub.seq = Math.max(sub.seq, e.seq);
        break;
      }
      case "resync":
        if (this.subscription) this.subscription.seq = msg.seq;
        break;
      case "transcript":
      case "transcript_resync": {
        const watch = this.watches.get(msg.sessionId);
        if (!watch) return;
        watch.seq = Math.max(watch.seq, msg.seq);
        for (const l of watch.listeners) l(msg);
        return;
      }
      case "activity":
        for (const { sessionIds, onActs } of [...this.followers]) {
          const acts = msg.acts.filter((a) => sessionIds.has(a.sessionId));
          if (acts.length > 0) onActs(acts);
        }
        return;
      default:
        break;
    }
    this.subscription?.listener(msg);
  }

  private sendSubscribe(): void {
    if (this.subscription) {
      this.send({ type: "subscribe", fromSeq: this.subscription.seq, agentEvents: false });
    }
  }

  private sendFollowed(): void {
    const sessionIds = [...new Set([...this.followers].flatMap((f) => [...f.sessionIds]))];
    this.send({ type: "watch_activity", sessionIds });
  }

  private send(msg: UiClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private closeIfIdle(): void {
    if (this.isWanted) return;
    const ws = this.ws;
    this.ws = undefined;
    clearTimeout(this.timer);
    clearTimeout(this.quiet);
    this.timer = undefined;
    ws?.close();
    this.setState("closed");
  }
}
