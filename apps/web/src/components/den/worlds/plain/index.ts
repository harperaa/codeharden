import { DOCUMENT } from "../../model/documents";
import type { DenMessage, DenNeed, DenWork, MountWorld } from "../../model/engine";
import { linkedNodes } from "../../model/links";
import { troubleText } from "../../model/trouble";
import { describeWork } from "../../model/work-words";
import { AnswerSet } from "../../talk/answer-set";
import { DoingCue } from "../../talk/doing-cue";
import { isInSight } from "../../talk/in-sight";
import { scrollable } from "../../talk/keys";
import { KillSwitch, meaningOf } from "../../talk/kill-switch";
import { MessageField } from "../../talk/message-field";
import { showNotice } from "../../talk/notice";
import "./plain.css";

const NAMES = { ask: "Stop the factory", now: "Stop now", start: "Start the factory again" };

/**
 * The Den without a world: the conversation, the work as sentences, and the controls. The last
 * resort when a world can't run, so it depends on nothing but the engine.
 */
export const mount: MountWorld = (host) => {
  const { root, engine, controls, openLink } = host;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}) =>
    Object.assign(document.createElement(tag), props);

  const log = make("div", { className: "log", role: "log", ariaLabel: "Conversation" });
  const offline = make("p", {
    role: "status",
    textContent: "Not connected. What you see may be out of date.",
  });
  const work = make("ul", { ariaLabel: "Work in progress" });
  const field = make("textarea", { rows: 2 });
  const form = make("form");
  form.append(field, make("button", { type: "submit", textContent: "Send" }));
  const stop = make("button");
  const carryOn = make("button", { textContent: "Carry on" });
  const nav = make("nav");
  nav.append(stop, carryOn, controls);
  for (const button of [stop, carryOn]) button.dataset.control = "";
  const notice = make("p", { className: "notice", role: "alert" });
  const doing = new DoingCue(engine, { isStill: () => host.reduced });
  root.append(log, doing.element, offline, work, notice, form, nav);

  /** The words of a message, and between them its documents as they were written. */
  const wordsOf = (message: DenMessage): Node[] => {
    let start = 0;
    return message.text.split(DOCUMENT).flatMap((part, i) => {
      const nodes: Node[] = linkedNodes(message, openLink, start, start + part.length);
      start += part.length + DOCUMENT.length;
      const written = message.documents?.[i]?.source;
      return written ? [...nodes, make("pre", { textContent: written })] : nodes;
    });
  };

  /** A message, and its question while that is open. It stays the same element. */
  const line = (message: DenMessage) => {
    const element = make("div", { className: message.from });
    const words = make("div", { className: "words" });
    const detail = make("p", { className: "detail" });
    const group = make("div", { className: "answers", role: "group", ariaLabel: "Your answer" });
    element.append(words);
    const answers = new AnswerSet({
      group,
      draw: ({ label, hint }) => {
        const button = make("button");
        button.append(make("span", { textContent: label }));
        if (hint) button.append(make("small", { textContent: hint }));
        return button;
      },
      choose: (need, option) =>
        engine
          .choose(need.id, option.id)
          .catch((reason) => say(troubleText("That didn't go through.", reason))),
    });
    let said = "";
    const ask = (need: DenNeed) => {
      if (!group.isConnected) element.append(detail, group);
      if (detail.textContent !== need.detail) detail.textContent = need.detail;
      detail.id = `need-${need.id}`;
      detail.hidden = !need.detail;
      answers.show(need, need.detail ? detail : null);
      if (answers.text) detail.after(answers.text.more);
    };
    /** All of what is being approved is on screen together with its buttons, or it scrolls. */
    const fit = () => {
      const { text } = answers;
      text?.fit(log.clientHeight - (element.offsetHeight - text.element.offsetHeight) - 24);
    };
    return {
      element,
      fit,
      isUnread: () => answers.text?.isRead === false,
      reading: () => answers.text?.element,
      forget: () => answers.clear(),
      draw(now: DenMessage) {
        const key = JSON.stringify([now.text, now.links, now.documents]);
        if (key !== said) words.replaceChildren(...wordsOf(now));
        said = key;
        if (now.need && now.answered === null) ask(now.need);
        else if (answers.need) {
          answers.clear();
          detail.remove();
          group.remove();
        }
      },
    };
  };
  /** Work in one sentence. What waits for you and isn't asked right now can be asked here. */
  const row = (w: DenWork) => {
    const item = make("li", { textContent: `${describeWork(w)} ` });
    const { need } = w;
    const isAsked = engine.state.messages.some((m) => m.need?.id === need?.id && !m.answered);
    if (!need || isAsked) return item;
    const button = make("button", { type: "button", className: "instead" });
    button.textContent = "Answer it now";
    button.onclick = () => engine.recall(need.id);
    item.append(button);
    return item;
  };
  let listed = "";
  const lines = new Map<string, ReturnType<typeof line>>();
  const draw = () => {
    const { state } = engine;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const ids = new Set(state.messages.map((message) => message.id));
    for (const [id, { element, forget }] of lines) {
      if (ids.has(id)) continue;
      forget();
      element.remove();
      lines.delete(id);
    }
    state.messages.forEach((message, i) => {
      const known = lines.get(message.id) ?? line(message);
      lines.set(message.id, known);
      known.draw(message);
      // Only what isn't in its place is moved: moving takes the keyboard out of it.
      if (log.children[i] !== known.element)
        log.insertBefore(known.element, log.children[i] ?? null);
    });
    for (const { fit } of lines.values()) fit();
    if (atEnd) log.scrollTop = log.scrollHeight;
    const live = state.works.filter((w) => w.state !== "done" && w.state !== "dropped");
    const rows = live.map(row);
    const list = rows.map((r) => r.textContent).join("\n");
    // Only when it says something else: a button in it can have the keyboard.
    if (list !== listed) work.replaceChildren(...rows);
    listed = list;
    offline.hidden = !state.offline;
    const meaning = meaningOf(state);
    stop.textContent = NAMES[meaning];
    control.means(meaning);
    carryOn.hidden = meaning !== "now";
    back.means(meaning === "now" ? "start" : null);
    talk.look();
  };

  const asking = () => engine.state.messages.findLast((m) => m.need && m.answered === null);
  const talk = new MessageField({
    engine,
    field,
    question: () => {
      const message = asking();
      const shown = message && lines.get(message.id);
      return shown && isInSight(shown.element, log) ? message.need : null;
    },
    reading: () => scrollable(lines.get(asking()?.id ?? "")?.reading(), log),
    isUnread: () => {
      const id = asking()?.id;
      return id !== undefined && (lines.get(id)?.isUnread() ?? false);
    },
    hint: "Ask for anything",
    changed: () => {},
    tell: (next) => showNotice(notice, next),
  });
  const say = (text: string) => talk.say({ text });
  form.onsubmit = (event) => {
    event.preventDefault();
    void talk.send();
  };
  const [control, back] = [stop, carryOn].map(
    (button) =>
      new KillSwitch(button, {
        engine,
        ask: () => engine.askStop(),
        failed: say,
        leave: () => talk.focus(),
      }),
  ) as [KillSwitch, KillSwitch];

  const off = engine.subscribe(draw);
  const sizes = new ResizeObserver(() => {
    for (const { fit } of lines.values()) fit();
  });
  sizes.observe(log);
  draw();
  log.scrollTop = log.scrollHeight;
  return {
    focus: () => talk.focus(),
    destroy() {
      off();
      sizes.disconnect();
      talk.destroy();
      doing.destroy();
      for (const { forget } of lines.values()) forget();
      root.replaceChildren();
    },
  };
};
