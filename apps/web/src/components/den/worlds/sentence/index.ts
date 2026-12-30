import type { DenNeed, DenOption, MountWorld } from "../../model/engine";
import { troubleText } from "../../model/trouble";
import { DoingCue } from "../../talk/doing-cue";
import { readOn, scrollable } from "../../talk/keys";
import { KillSwitch } from "../../talk/kill-switch";
import { isAnotherWorld } from "../../talk/message-field";
import { type Notice, showNotice } from "../../talk/notice";
import { Director } from "./director";
import { buildParts } from "./parts";
import { createReader } from "./reader";
import { Stage } from "./stage";
import { forgetBaseline } from "./type/letters";
import { fontsReady, forgetMeasures } from "./type/metrics";
import { Voice } from "./voice";
import "./sentence.css";
import "./reading.css";

/**
 * The sentence: the factory and the conversation as one page of type, and nothing else. What it
 * says is decided in `director.ts`, how it is laid out in `stage.ts`, how it moves in `type/`,
 * and how it is put into words in `grammar/`.
 */
export const mount: MountWorld = (host) => {
  const { root, engine } = host;
  /** What has the page. */
  let shown: string | null = null;
  const doing = new DoingCue(engine, {
    isStill: () => host.reduced,
    // What the agents do is what the page itself says, unless something else has the page.
    isDue: ({ who }) => who === "chat" || (shown !== null && shown !== "sentence"),
  });
  const parts = buildParts(host.controls, doing.element);
  root.append(parts.root);
  const over = new AbortController();
  const { signal } = over;
  const offs: (() => void)[] = [];

  const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  let notice: Notice | null = null;
  let told = "";
  const tell = () => {
    const { offline, now } = engine.state;
    parts.root.dataset.offline = String(offline);
    const lost = `No connection. This is how it was at ${clock.format(now)}.`;
    const shown = notice ?? (offline ? { text: lost } : null);
    // Drawn again only for something else: it may have a button, with the keyboard on it.
    const said = [shown?.text, shown?.beside?.text].filter(Boolean).join(" ");
    if (said === told) return;
    told = said;
    showNotice(parts.notice, shown);
  };
  let forgetting: ReturnType<typeof setTimeout> | undefined;
  /** Only for the field: what is said next to it goes through `voice.say`. */
  const say = (next: Notice | null) => {
    notice = next;
    tell();
    clearTimeout(forgetting);
    if (next && !next.stays) forgetting = setTimeout(() => voice.quiet(), 9000);
  };
  const attempt = (action: Promise<void>) =>
    action.catch((reason) =>
      voice.say({ text: troubleText("That didn't go through. Try again.", reason) }),
    );
  /** The needs an answer is on its way for. Stopping never waits for one. */
  const underway = new Set<string>();
  const choose = async (need: DenNeed, option: DenOption) => {
    if (underway.has(need.id) && need.kind !== "stop") return;
    underway.add(need.id);
    await attempt(engine.choose(need.id, option.id));
    underway.delete(need.id);
  };

  const reader = createReader({
    into: parts.root,
    body: parts.body,
    log: parts.log,
    engine,
    choose,
    openLink: (href) => host.openLink(href),
  });
  const stage = new Stage(
    parts,
    {
      press: (phrase) => press(phrase),
      choose: async (need, option) => {
        voice.focus();
        await choose(need, option);
      },
      show: (page) => {
        voice.look();
        shown = page.kind;
        doing.look();
        labelField();
        reader.showBody(page.body ?? null);
        const isPast = page.kind === "past";
        if (parts.log.classList.contains("is-open") === isPast) return;
        parts.log.classList.toggle("is-open", isPast);
        parts.log.tabIndex = isPast ? 0 : -1;
        reader.showLog(isPast);
        parts.log.scrollTop = parts.log.scrollHeight;
      },
      lostFocus: () => voice.focus(),
    },
    host.reduced,
  );
  const director = new Director({
    engine,
    stage,
    isStill: () => host.reduced,
    isTouched: () => parts.hits.matches(":hover, :focus-within"),
  });
  const isChange = isAnotherWorld(engine);
  const voice = new Voice({
    engine,
    field: parts.field,
    signal,
    // The one on the page, or named above the draft, whichever waits by now.
    question: () => stage.asked,
    isStopAway: () => director.isStopAside,
    isUnread: () => {
      const { asked } = stage;
      return !!asked?.detail && !stage.hasRead(asked);
    },
    reading: () => (director.isPast ? parts.log : stage.scrolling),
    write: (draft) => director.write(draft),
    leaves(text) {
      director.draft = null;
      director.talk.youSaid({
        id: "sending",
        from: "you",
        text,
        streaming: false,
        at: engine.now(),
        need: null,
        answered: null,
      });
    },
    returned: () => director.talk.clear(),
    tell: say,
  });

  /** Whom one writes to can change while the page says the same. */
  function labelField(): void {
    const { answering } = voice;
    const label = answering ? `Answer: ${answering.question}` : `Write to ${engine.state.partner}`;
    if (parts.field.ariaLabel !== label) parts.field.ariaLabel = label;
  }

  const leaveDraft = () => voice.clear();
  /** The question that has taken the page from what was half written. */
  let instead: string | null = null;
  let isMakingRoom = false;
  /** That is on the page again once the question is settled or set aside. */
  const bringBack = () => {
    if (isMakingRoom) return;
    if (instead !== null && director.composer.asking?.id === instead) return;
    instead = null;
    voice.bringBack();
  };
  const makeRoom = (ask: () => void) => {
    voice.putAway();
    // The engine tells of the question before this knows which one it is.
    isMakingRoom = true;
    ask();
    isMakingRoom = false;
    instead = director.composer.asking?.id ?? null;
    bringBack();
  };
  const showPast = (isPast: boolean) => {
    if (isPast && voice.text) return;
    director.showPast(isPast);
    if (isPast) requestAnimationFrame(() => (parts.log.scrollTop = parts.log.scrollHeight));
  };
  /** A phrase was pressed: a choice answers, a link opens, anything else says more about itself. */
  function press(phrase: string): void {
    const [kind = "", id = "", rest = ""] = phrase.split(":");
    const { opened } = director;
    if (kind === "o") {
      // The question the words are part of, whichever one waits by now.
      const need = stage.page?.need;
      const option = need?.options.find((one) => one.id === phrase.slice(2));
      if (need && option) void choose(need, option);
      voice.focus();
    } else if (kind === "a") {
      const url = director.composer.links.get(phrase);
      if (url) host.openLink(url);
    } else if (phrase === "aside") {
      makeRoom(() => director.takeUp());
    } else if (kind === "p")
      director.open({ id: `g:${id}`, projectId: phrase.slice(id.length + 3) });
    else if (kind === "more") director.open({ ...opened, id: `g:${id}`, from: Number(rest) });
    else director.open(opened?.id === phrase ? null : { id: phrase });
  }

  const killSwitch = new KillSwitch(parts.stop, {
    engine,
    ask: () =>
      makeRoom(() => {
        showPast(false);
        engine.askStop();
      }),
    failed: (text) => voice.say({ text }),
    leave: () => voice.focus(),
  });
  parts.stop.addEventListener("click", () => voice.focus());
  const labelStop = () => {
    const { stopped } = engine.state;
    parts.root.dataset.stopped = String(stopped);
    parts.stop.setAttribute(
      "aria-label",
      stopped ? "Stopped. Start the factory again" : "Stop the factory",
    );
    parts.stopLabel.textContent = stopped ? "Go" : "Stop";
    killSwitch.means(stopped ? "start" : "ask");
  };
  parts.earlier.addEventListener("click", () => {
    showPast(!director.isPast);
    if (director.isPast) parts.log.focus({ preventScroll: true });
    else voice.focus();
  });
  for (const name of ["scroll", "pointerdown", "keydown"])
    parts.reading.addEventListener(name, () => director.talk.keepReading(), { passive: true });

  parts.log.addEventListener(
    "scroll",
    () => {
      if (director.isPast && parts.log.scrollTop < 200) reader.showEarlier();
    },
    { passive: true },
  );

  // Wherever the focus is, starting to type is talking.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      const target = event.target as Element | null;
      const isOurs =
        target === document.body || (target instanceof Node && parts.root.contains(target));
      if (!isOurs) return;
      // The space bar never begins a draft: it presses, or it goes on reading.
      if (event.key === " ") {
        if (target === parts.field || target?.closest("button, a, summary")) return;
        if (scrollable(target as HTMLElement)) return;
        event.preventDefault();
        readOn(director.isPast ? parts.log : stage.scrolling, event);
      } else if (event.key.length === 1 && target !== parts.field) voice.focus();
      else if (event.key === "Escape") {
        if (voice.text) leaveDraft();
        else {
          director.back();
          bringBack();
        }
        voice.focus();
      } else if (!voice.text) scrollBy(event);
    },
    { signal },
  );
  /** The conversation is one gesture up from the page, whatever makes the gesture. */
  const isAtEnd = () => parts.log.scrollHeight - parts.log.scrollTop - parts.log.clientHeight < 60;
  function scrollBy(event: KeyboardEvent): void {
    const isUp = event.key === "ArrowUp" || event.key === "PageUp";
    const isDown = event.key === "ArrowDown" || event.key === "PageDown";
    const isReading = event.target instanceof Node && parts.reading.contains(event.target);
    if ((!isUp && !isDown) || isReading) return;
    if (!director.isPast) {
      if (!isUp) return;
      showPast(true);
    } else if (isDown && isAtEnd()) showPast(false);
    else parts.log.scrollBy({ top: (isUp ? -1 : 1) * (event.key.startsWith("Page") ? 500 : 120) });
    event.preventDefault();
  }
  let turnedAt = Number.NEGATIVE_INFINITY;
  const swipe = (up: boolean) => {
    if (performance.now() - turnedAt < 600) return;
    if (up ? director.isPast || voice.text : !director.isPast || !isAtEnd()) return;
    turnedAt = performance.now();
    showPast(up);
  };
  parts.root.addEventListener(
    "wheel",
    (event) => {
      const { reading } = parts;
      if (
        event.target instanceof Node &&
        reading.contains(event.target) &&
        (reading.scrollTop > 0 || event.deltaY > 0)
      )
        return;
      if (Math.abs(event.deltaY) > 8) swipe(event.deltaY < 0);
    },
    { passive: true },
  );
  let touchY: number | null = null;
  parts.root.addEventListener(
    "touchstart",
    (event) => (touchY = event.touches[0]?.clientY ?? null),
    { passive: true },
  );
  parts.root.addEventListener(
    "touchmove",
    (event) => {
      const y = event.touches[0]?.clientY;
      const isReading = event.target instanceof Node && parts.reading.contains(event.target);
      if (touchY === null || y === undefined || isReading || Math.abs(y - touchY) < 50) return;
      swipe(y > touchY);
      touchY = y;
    },
    { passive: true },
  );
  // A tap on the open page is a tap on the text field; in your own words it moves the caret.
  parts.root.addEventListener("click", (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest("button, a, .sentence-reading, .is-open")
    )
      return;
    const box = parts.root.getBoundingClientRect();
    const offset = director.draft
      ? stage.offsetAt(event.clientX - box.left, event.clientY - box.top)
      : null;
    if (offset === null) voice.focus();
    else voice.place(offset);
  });

  let size = "";
  const resize = () => {
    const now = [
      parts.root.clientWidth,
      parts.root.clientHeight,
      Math.round(window.visualViewport?.height ?? 0),
    ].join();
    if (now === size) return;
    size = now;
    stage.layAgain();
  };
  const resizing = new ResizeObserver(resize);
  resizing.observe(parts.root);
  window.visualViewport?.addEventListener("resize", resize, { signal });

  const measureAgain = () => {
    forgetMeasures();
    forgetBaseline();
    stage.layAgain();
  };
  offs.push(
    host.onMotion(() => stage.press.setStill(host.reduced)),
    engine.on("stopped", labelStop),
    engine.on("resumed", labelStop),
    engine.on("reset", labelStop),
    engine.subscribe(tell),
    engine.subscribe(labelField),
    engine.subscribe(bringBack),
  );
  labelStop();
  tell();
  void fontsReady().then(() => {
    if (signal.aborted) return;
    director.start(isChange);
    // Letters of another alphabet bring their own part of the font, a moment later.
    document.fonts.addEventListener("loadingdone", measureAgain, { signal });
  });

  return {
    focus: () => voice.focus(),
    destroy() {
      over.abort();
      for (const off of offs) off();
      clearTimeout(forgetting);
      resizing.disconnect();
      director.destroy();
      stage.destroy();
      reader.destroy();
      doing.destroy();
      forgetMeasures();
      parts.root.remove();
    },
  };
};
