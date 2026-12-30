import type { DenProject } from "@codeden/contracts";
import type { DenMessage, DenWork } from "../../model/engine";
import type { Director } from "./director";
import { SHIPPED_KEY } from "./grammar/sentence";
import { shorten, tidy } from "./grammar/titles";
import { failedPage, type Page, shippedPage } from "./pages";
import { readReply } from "./reply";

/**
 * The few things that get the page to themselves for a moment: something ships, something fails,
 * everything stops, the last person leaves. Each ends in the sentence that is true after it, and
 * each gives way at once to a question, a stop or your own words.
 */
const NEWS_MS = 6200;
const GREEN_MS = 2600;
const DRAIN_MS = 1150;

export class Moments {
  /** The page of the moment, while there is one. */
  page: Page | null = null;
  news: DenWork[] = [];
  isFresh = false;
  found: { count: number; projectName: string } | null = null;
  /** What was said about the stop, kept under it. */
  lastWord: string | null = null;
  private stopping = false;
  private parting = false;
  private stoppedAt = Number.NEGATIVE_INFINITY;
  private shippedTitle: string | null = null;

  constructor(private readonly director: Director) {}

  /** Whether the page has to be left alone now. What can't wait ends a parting, not a stop. */
  holds(isForced: boolean): boolean {
    if (this.stopping) return true;
    if (this.parting && !isForced) return true;
    this.parting = false;
    return false;
  }

  ship(work: DenWork): void {
    const { director } = this;
    const { stage } = director;
    const isFree =
      !director.draft && !director.isPast && !director.composer.asking && !director.talk.den;
    if (work.source === "you" && isFree) {
      this.shipYours(work);
      return;
    }
    if (!isFree || director.talk.isOn || director.opened || stage.page?.kind !== "sentence") {
      director.turn();
      return;
    }
    this.news = [work, ...this.news];
    this.isFresh = true;
    director.turn(true);
    // News is left alone while it is read; what else changed is in the next sentence.
    director.rest(NEWS_MS + 200);
    director.after("green", GREEN_MS, () => {
      this.isFresh = false;
      stage.press.setTone("news", undefined);
    });
    director.after("news", NEWS_MS, () => {
      this.news = [];
      this.isFresh = false;
      this.land((phrase) => phrase === "news");
    });
  }

  /** Your request: its words at full weight, green for an instant, then into the number. */
  private shipYours(work: DenWork): void {
    const { director } = this;
    this.clearNews();
    director.opened = null;
    this.shippedTitle = work.title;
    const main = shippedPage(work, director.composer.askedFor(work));
    const page: Page = { kind: "shipped", main, stopAt: "main", caret: null, max: 150, tail: 0.4 };
    this.page = page;
    director.turn(true);
    director.after("green", 1300, () => director.stage.press.setTone("shipped", undefined));
    director.after("moment", 3500, () => {
      if (this.page !== page) return;
      this.page = null;
      this.land((phrase) => phrase === "shipped");
      director.after("moment", 4200, () => {
        if (!director.talk.isOn) director.talk.end();
      });
    });
  }
  /** The weight of a title goes into the number of what shipped, which turns over and swells. */
  private land(isIt: (phrase: string | undefined) => boolean): void {
    const { director } = this;
    director.how = {
      absorb: { test: (token) => !!token.heavy && isIt(token.phrase), into: SHIPPED_KEY },
    };
    director.turn(true);
    director.how = null;
    director.stage.press.strike("shipped", 0.4, 620);
  }

  /** It fails: the words lose their footing, red once, and become the question. */
  fail(work: DenWork): void {
    const { director } = this;
    const { stage } = director;
    const { asking } = director.composer;
    this.clearNews();
    if (
      !work.need ||
      director.draft ||
      director.isPast ||
      director.talk.isOn ||
      this.page ||
      (asking && asking.workId !== work.id)
    ) {
      director.turn(true);
      return;
    }
    director.opened = null;
    const title = shorten(tidy(work.title));
    const at = (isStruck: boolean): Page => ({
      kind: "failed",
      main: failedPage(title, isStruck),
      stopAt: "foot",
      caret: null,
      max: 150,
      tail: 0.1,
    });
    this.page = at(false);
    director.turn(true);
    director.after("moment", 1500, () => {
      if (this.page?.kind !== "failed") return;
      this.page = at(true);
      director.turn(true);
      stage.press.setTone("failed", "failed");
      stage.press.fall("failed");
      director.after("moment", 1800, () => {
        if (this.page?.kind !== "failed") return;
        this.page = null;
        director.turn(true);
      });
    });
  }

  find({ name }: DenProject, count: number): void {
    if (!count) return;
    const before = this.found?.projectName === name ? this.found.count : 0;
    this.found = { count: before + count, projectName: name };
    this.director.after("found", NEWS_MS, () => {
      this.found = null;
      this.director.turn();
    });
    this.director.turn();
  }

  /** A stop: the weight drains out of every word at once, into the full stop. One thin word is left. */
  halt(): void {
    const { director } = this;
    const { den } = director.talk;
    this.clear();
    this.stoppedAt = performance.now();
    // The word about the stop can come just before the stop itself. A reply is about something
    // else, and is still there once everything stands still.
    if (den?.markdown === undefined) {
      const isWord = den && !den.streaming && !readReply(den).body;
      if (isWord && director.engine.now() - den.at < 6000) this.lastWord = den.text;
      director.talk.clear();
    }
    director.opened = null;
    if (director.draft || director.isPast) {
      director.turn(true);
      return;
    }
    this.stopping = true;
    director.stage.drain(DRAIN_MS);
    director.after("moment", director.isStill ? 0 : DRAIN_MS + 100, () => {
      this.stopping = false;
      director.forgetPage();
      director.turn(true);
    });
  }

  /** Software to dark: "you" leaves first, and the line closes over the gap. */
  change(): void {
    const { director } = this;
    const { engine, stage, isStill } = director;
    if (
      stage.page?.kind !== "sentence" ||
      isStill ||
      engine.state.factory !== "dark" ||
      this.stopping
    ) {
      director.turn(true);
      return;
    }
    this.clearNews();
    this.parting = true;
    stage.lose(
      (token) => !!token.person,
      () => {
        if (!this.parting) return;
        director.how = { pace: 70 };
        director.turn(true);
      },
    );
  }

  /**
   * Whether this message is heard out before it gets a page: after a stop it belongs under the one
   * word that is left, and after your request shipped it may only repeat what the page just said.
   */
  takes(message: DenMessage): boolean {
    const isAfterStop =
      this.director.engine.state.stopped && performance.now() - this.stoppedAt < 8000;
    if (!isAfterStop && !this.shippedTitle) return false;
    if (this.follow) return false;
    this.follow = message;
    if (!message.streaming) this.hears(message);
    return true;
  }
  /** That message is complete. True when nothing more is to be done with it. */
  hears(message: DenMessage): boolean {
    if (this.follow !== message) return false;
    this.follow = null;
    const { shippedTitle } = this;
    this.shippedTitle = null;
    if (this.director.engine.state.stopped) {
      if (message.markdown === undefined && readReply(message).body === null) {
        this.lastWord = message.text;
        this.director.turn(true);
        return true;
      }
    } else if (
      shippedTitle &&
      message.text.includes(shippedTitle) &&
      message.text.length < shippedTitle.length + 60
    )
      return true;
    // It has a page of its own then; the stop has been told.
    this.stoppedAt = Number.NEGATIVE_INFINITY;
    this.director.talk.denSaid(message);
    return true;
  }
  private follow: DenMessage | null = null;

  /** Gives the page back: something more important wants it. */
  end(): void {
    this.page = null;
    this.clearNews();
    this.director.cancel("moment");
    // Nothing else would let go of the page now.
    if (this.stopping || this.parting) this.director.forgetPage();
    this.stopping = this.parting = false;
  }
  clear(): void {
    this.end();
    this.found = null;
    this.lastWord = null;
    this.follow = null;
    this.shippedTitle = null;
  }
  private clearNews(): void {
    this.news = [];
    this.isFresh = false;
    this.director.cancel("news");
    this.director.cancel("green");
  }
}
