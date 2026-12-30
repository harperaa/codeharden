import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import type { MountWorld } from "../../model/engine";
import { DoingCue } from "../../talk/doing-cue";
import { Hall, type PageSide } from "./scene/hall";
import { layoutFor } from "./scene/layout";
import { MAX_LETTERS } from "./scene/pour";
import type { SoundPort } from "./scene/sound-port";
import type { Ear } from "./sound";
import { SoundSwitch } from "./sound-switch";
import { Breaker } from "./talk/breaker";
import { Composer } from "./talk/composer";
import { Conversation } from "./talk/conversation";
import { Cleanup, make } from "./talk/dom";
import { readLetters } from "./talk/letters";
import { standing } from "./talk/phrases";
import { WorkTargets } from "./talk/work-targets";
import "./lights.css";
import "./talk/conversation.css";
import "./talk/asking.css";
import "./talk/composer.css";

/**
 * Lights out: a factory hall of monumental scale, in the dark. You stand at its near end with a
 * line of text in front of you, and you only ever see the machine by the light of its own work.
 *
 * `talk/` is the page (the conversation, the caret, the controls), `scene/` is what happens in the
 * hall and where, and `gl/` draws it. The words come first: they are there, and the keyboard
 * works, before the hall is.
 */
export const mount: MountWorld = (host) => {
  const { root, engine } = host;
  const cleanup = new Cleanup();
  let hall: Hall | null = null;
  let targets: WorkTargets | null = null;
  let over = false;
  let sound: SoundPort | null = null;

  const conversation = new Conversation(
    engine,
    {
      shaped: () => hall?.shade(),
      settled: () => composer.focus(),
      tell: (text) => (text ? composer.say(text) : composer.quiet()),
      describe: () => standing(engine.state),
      openLink: (href) => host.openLink(href),
    },
    () => host.reduced,
    cleanup,
  );
  const composer = new Composer(
    engine,
    {
      typing: !host.picture,
      question: () => conversation.question,
      isUnread: () => conversation.isUnread,
      reading: () => conversation.reading,
      leafs: () => conversation.leaf(),
      sent: () => conversation.follow(),
      tell: (notice) => conversation.complain(notice),
    },
    cleanup,
  );
  const breaker = new Breaker(engine, {
    used: () => {
      conversation.follow();
      composer.quiet();
      composer.focus();
    },
    failed: (text) => composer.say(text),
  });

  const canvas = make("canvas", "hall");
  const fade = make("canvas", "fade");
  for (const element of [canvas, fade]) element.setAttribute("aria-hidden", "true");
  const talk = make("section", "talk");
  const offline = make("p", "offline", "Not connected. What you see may be out of date.");
  offline.setAttribute("role", "status");
  const controls = make("nav", "controls");
  controls.setAttribute("aria-label", "Factory");
  controls.append(breaker.button, host.controls);
  const doing = new DoingCue(engine, { isStill: () => host.reduced });
  cleanup.add(() => doing.destroy());
  talk.append(...conversation.elements, doing.element, offline, composer.form, controls);
  root.append(canvas, fade, talk);

  const measure = () => {
    const { words } = layoutFor(root.clientWidth, root.clientHeight);
    root.style.setProperty("--words-left", `${words.left}px`);
    root.style.setProperty("--words-width", `${words.width}px`);
  };
  const wake = () => {
    controls.dataset.awake = String(host.awake);
    // The signs need power as well.
    hall?.setReached(host.awake && !engine.state.stopped);
  };
  const sync = () => {
    const { state } = engine;
    breaker.sync();
    conversation.sync();
    composer.look();
    offline.hidden = !state.offline;
    talk.setAttribute("aria-label", `Conversation with ${state.partner}`);
    controls.dataset.stopped = String(state.stopped);
    wake();
  };

  measure();
  sync();
  conversation.reset(engine.state.messages);
  cleanup.add(engine.on("reset", () => conversation.reset(engine.state.messages)));
  cleanup.add(engine.on("message", ({ message }) => conversation.add(message)));
  cleanup.add(engine.on("delta", ({ message, delta }) => conversation.extend(message, delta)));
  cleanup.add(engine.on("said", ({ message }) => conversation.finish(message)));
  cleanup.add(engine.on("earlier", ({ messages }) => conversation.addEarlier(messages)));
  cleanup.add(engine.on("answered", () => conversation.sync()));
  cleanup.add(engine.subscribe(sync));
  cleanup.add(host.onAwake(wake));

  const corner = () => root.getBoundingClientRect();
  /** A picture of the Den is shown smaller than it is laid out. */
  const shown = () => corner().width / root.clientWidth || 1;
  const page: PageSide = {
    lettersOf(messageId) {
      const row = conversation.wordsOf(messageId);
      return row ? readLetters(row.words, root, MAX_LETTERS) : null;
    },
    setPouring(messageId, state) {
      const element = conversation.wordsOf(messageId)?.element;
      if (!element) return;
      if (state) element.dataset.pouring = state;
      else delete element.dataset.pouring;
    },
    mouth() {
      const words = conversation.wordsEnd();
      const { left, top } = corner();
      return { x: (words.right - left) / shown(), y: (words.bottom - top) / shown() };
    },
    readingTop: () => (conversation.readingTop() - corner().top) / shown(),
    askedAbout: () => conversation.asking?.need?.workId ?? null,
    piecesMoved: () => targets?.sync(),
  };

  // A picture of this world is only to look at.
  if (!host.picture) {
    const ear: Ear = (at) => {
      if (!hall) return { metres: 40, across: 0 };
      const { x, metres } = hall.renderer.toPage(at);
      const ahead = metres > 2;
      return {
        metres: Math.hypot(at[0], metres),
        across: ahead ? (x / hall.renderer.width) * 2 - 1 : Math.sign(at[0]),
      };
    };
    const hearing = new SoundSwitch(ear, (port) => {
      sound = port;
      hall?.setSound(port);
    });
    host.addSetting(hearing.setting);
    cleanup.add(() => hearing.destroy());
  }

  /** The hall itself, once the words are on the page and the typeface is there to paint with. */
  const open = async () => {
    const font = getComputedStyle(root).fontFamily;
    await document.fonts.load(`700 40px ${font}`);
    await new Promise((painted) => requestAnimationFrame(() => setTimeout(painted, 0)));
    if (over) return;
    const made = new Hall(host, page, { hall: canvas, fade }, font);
    await made.prepare();
    if (over) {
      made.dispose();
      return;
    }
    hall = made;
    made.open();
    targets = new WorkTargets(
      {
        renderer: made.renderer,
        pieces: () => made.stage.pieces.values(),
        get: (id) => made.stage.get(id),
      },
      {
        point: (piece) => {
          made.hand.hold(piece);
          made.signs.setPointed(piece !== null);
        },
        canAsk: ({ work }) => !!work.need && work.need.id !== conversation.asking?.need?.id,
        ask: ({ work }) => {
          if (work.need) engine.recall(work.need.id);
          composer.focus();
        },
      },
      cleanup,
    );
    root.insertBefore(targets.group, talk);
    root.append(targets.label);
    targets.sync();
    wake();
    made.setSound(sound);
    cleanup.add(host.onTheme(() => made.setTheme()));
    cleanup.add(host.onMotion(() => made.reset()));
    cleanup.add(engine.subscribe(() => targets?.sync()));
    cleanup.listen(root, "pointermove", (event) => {
      if (event.pointerType !== "mouse" || host.theme === "light") return;
      if (event.target instanceof Node && talk.contains(event.target)) return;
      const { left, top } = corner();
      made.hand.point(event.clientX - left, event.clientY - top);
    });
    // The card forgot every picture it had: all of them are drawn again.
    const redraw = () => {
      made.renderer.restored();
      made.reset();
    };
    canvas.addEventListener("webglcontextrestored", redraw);
    cleanup.add(() => canvas.removeEventListener("webglcontextrestored", redraw));
    cleanup.add(
      onPageHidden(() => {
        // What happened while nobody looked is not played back: it is simply so.
        if (pageHidden()) made.pause();
        else made.reset();
      }),
    );
  };
  open().catch((reason: unknown) => {
    if (!over) host.giveUp(reason);
  });

  const sizes = new ResizeObserver(() => {
    measure();
    hall?.resize();
    conversation.toEnd();
  });
  sizes.observe(root);

  return {
    focus: () => composer.focus(),
    destroy() {
      over = true;
      sizes.disconnect();
      cleanup.run();
      hall?.dispose();
      hall = null;
      targets = null;
      root.replaceChildren();
    },
  };
};
