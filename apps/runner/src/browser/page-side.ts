/**
 * What the runner does inside a document (§12.2), in the browser's isolated world: the page's
 * scripts can't see it, change what it calls, or answer for it. `page-world.ts` brings it there.
 *
 * Every command names the document it is for, by an id only that document's isolated world holds.
 * The check and the deed are one step in there, so a document that was replaced can't be acted on:
 * the one that took its place has another id and does nothing.
 *
 * Source text rather than functions: the runner has no DOM types, and what a build adds to a
 * function's body doesn't exist in the page.
 */

/** Trusted events a document received since it was first asked: its receipts for real input. */
export interface Receipts {
  move: number;
  down: number;
  /** Presses kept from the page, because they were beside the element they were for. */
  missed: number;
  key: number;
  wheel: number;
}

/** Where a document stands: its receipts, and whether the keyboard is in it. */
export interface Standing extends Receipts {
  /**
   * It or a frame inside it has the keyboard. A frame of another site can't tell while the window
   * is in the background: `Documents.hasKeyboard` asks the page around it.
   */
  focused: boolean;
  /** The keyboard is in one of its elements that is a frame. */
  inFrame: boolean;
}

export type FieldKind = "text" | "editor" | "other";

/** The commands, what each takes and what it answers. All but `who` are for one document. */
export interface PageCommands {
  /** Which document this is. */
  who: { args: object; answer: { id: string; url: string; origin: string } };
  standing: { args: object; answer: Standing };
  /** The next presses are for a named element, or for anything (without `node`). */
  aim: { args: { node?: string }; answer: Standing };
  /** Whether a frame element (the command is asked of it) has the focus in this document. */
  active: { args: object; answer: boolean };
  /** Whether a frame element (the command is asked of it) can be seen, and not seen through. */
  plain: { args: object; answer: boolean };
  /** Remember the element the command is asked of (`Documents.name`), for the ones below. */
  name: { args: { node: string }; answer: true };
  /** What typing into a named element means. */
  kind: { args: { node: string; text: string }; answer: FieldKind };
  /** Scroll a named element to an edge or the middle of what is visible, away from what covers it. */
  scroll: { args: { node: string; to: "start" | "center" | "end" }; answer: true };
  /** The middle of the part of a named element that is in view; null when none of it is. */
  middle: { args: { node: string }; answer: { x: number; y: number } | null };
  /** What is over a named element at a point, in the words of `failure.ts`; null when nothing is. */
  over: { args: { node: string; x: number; y: number }; answer: string | null };
  /** A point in a frame (the command is asked of its element) as this document counts it. */
  outOf: { args: { x: number; y: number }; answer: { x: number; y: number } | null };
  /**
   * A point here as the document in a frame counts it. `over`: something else is there. Null, as
   * above: it can't be told, because the frame is turned.
   */
  into: {
    args: { x: number; y: number };
    answer: { x: number; y: number } | { over: string } | null;
  };
  /** Replace the text of an input or textarea. False: the page moved the focus away from it. */
  replace: { args: { node: string; text: string }; answer: boolean };
  /** An editor in two steps: it hears of a selection a moment after it was made. */
  selectAll: { args: { node: string }; answer: boolean };
  insert: { args: { node: string; text: string }; answer: boolean };
  /** Press Enter on a named element, with what the browser does for it. */
  enter: { args: { node: string }; answer: true };
}

/** Evaluates to the function that answers a command, asked of `root`. */
export const PAGE_SIDE = `(() => {
  let own = null;
  const frames = ["iframe", "frame", "object", "embed", "fencedframe"];
  const getter = (type, name) => Object.getOwnPropertyDescriptor(type.prototype, name).get;

  const start = () => {
    own = {
      doc: document,
      id: crypto.getRandomValues(new Uint32Array(4)).join("-"),
      seen: { move: 0, down: 0, missed: 0, key: 0, wheel: 0 },
      aim: null,
      nodes: new Map(),
      // A command can be asked again when a page is slow to answer: it is done once.
      answers: new Map(),
    };
    const { seen } = own;
    const receive = (type, name) =>
      addEventListener(type, (event) => event.isTrusted && seen[name]++, {
        capture: true,
        passive: true,
      });
    receive("pointermove", "move");
    receive("keydown", "key");
    receive("wheel", "wheel");
    const press = (event) => {
      if (!event.isTrusted) return;
      const hit = !own.aim || isOn(event.composedPath(), own.aim);
      if (event.type === "pointerdown") seen[hit ? "down" : "missed"]++;
      if (hit) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    addEventListener("pointerdown", press, true);
    addEventListener("mousedown", press, true);
  };

  /** A press on the element, or on another part of the control it belongs to. */
  const isOn = (path, node) => {
    const control = node.closest("button, a, label, [role=button], [role=link]");
    const label = path.find((el) => el.localName === "label");
    return path.includes(node) || path.includes(control) || Boolean(label && label.control === node);
  };

  const active = () => {
    let at = document.activeElement;
    while (at && at.shadowRoot && at.shadowRoot.activeElement) at = at.shadowRoot.activeElement;
    return at;
  };
  const named = (args) => {
    const node = own.nodes.get(args.node);
    if (!node || node.ownerDocument !== document) throw new Error("gone");
    if (!node.isConnected) throw new Error("element was detached from the DOM");
    return node;
  };
  const around = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode().host;
  /** What gets a press at a point: the innermost element first, then what is around it. */
  const pathAt = (target, { x, y }) => {
    let hit = document.elementFromPoint(x, y);
    // Into the components around the target, also those that hide what is in them.
    const roots = [];
    for (let root = target.getRootNode(); root !== document; root = root.host.getRootNode()) {
      roots.unshift(root);
    }
    for (const root of roots) {
      const inner = hit === root.host ? root.elementFromPoint(x, y) : null;
      if (!inner || !root.contains(inner)) break;
      hit = inner;
    }
    const path = [];
    for (let el = hit; el; el = around(el)) path.push(el);
    return path;
  };
  const describe = (el) => {
    const text = (value) => value.replace(/\\s+/g, " ").trim().slice(0, 60);
    const attributes = [...el.attributes].filter(({ name }) => name !== "style");
    const all = attributes.map(({ name, value }) => " " + name + '="' + text(value) + '"').join("");
    return "<" + el.localName + all + ">" + text(el.textContent) + "</" + el.localName + ">";
  };
  /** What a press at a point would reach instead of the target; null when it is the target. */
  const overAt = (target, point) => {
    const path = pathAt(target, point);
    if (path.length === 0) return "element is outside of the viewport";
    return isOn(path, target) ? null : describe(path[0]) + " intercepts pointer events";
  };

  /** Where the document in a frame starts, inside its border, and how it is scaled. */
  const placeOf = (frame) => {
    if (frame.ownerDocument !== document) throw new Error("gone");
    for (let el = frame; el; el = around(el)) {
      const turn = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      if (!turn.is2D || turn.b || turn.c || turn.a <= 0 || turn.d <= 0) return null;
    }
    const box = frame.getBoundingClientRect();
    const scaleX = box.width / frame.offsetWidth || 1;
    const scaleY = box.height / frame.offsetHeight || 1;
    const style = getComputedStyle(frame);
    const inset = (side) =>
      (Number.parseFloat(style["border" + side + "Width"]) || 0) +
      (Number.parseFloat(style["padding" + side]) || 0);
    return {
      ...{ scaleX, scaleY },
      ...{ x: box.left + inset("Left") * scaleX, y: box.top + inset("Top") * scaleY },
    };
  };

  /** The field itself, or a label's. */
  const fieldOf = (node) => (node.localName === "label" && node.control) || node;

  const input = (field, inputType, data) => {
    const selection = getSelection();
    const range = selection.rangeCount ? selection.getRangeAt(0) : null;
    // The browser's own commands send no such event. A page that cancels it takes over.
    return field.dispatchEvent(
      new InputEvent("beforeinput", {
        ...{ inputType, data, bubbles: true, cancelable: true, composed: true },
        targetRanges: field.isContentEditable && range ? [new StaticRange(range)] : [],
      }),
    );
  };
  /** Put text in place of the selection, as typing it would. */
  const put = (field, text) => {
    if (text === "") {
      return !input(field, "deleteContentForward", null) || document.execCommand("forwardDelete");
    }
    return !input(field, "insertText", text) || document.execCommand("insertText", false, text);
  };

  /** What the browser does for an Enter no script took: submit a form, or break the line. */
  const defaultEnter = (node) => {
    const plain = node.contentEditable === "plaintext-only";
    if (node.isContentEditable && !plain) {
      return input(node, "insertParagraph", null) && document.execCommand("insertParagraph");
    }
    if (node.isContentEditable || node.localName === "textarea") {
      return input(node, "insertLineBreak", null) && document.execCommand("insertLineBreak");
    }
    if (node.localName !== "input") return node.click();
    if (!input(node, "insertLineBreak", null)) return;
    node.dispatchEvent(new Event("change", { bubbles: true }));
    if (node.type === "search") node.dispatchEvent(new Event("search", { bubbles: true }));
    const form = node.form;
    if (!form) return;
    // A form can have a field called "elements": ask the browser, not the form.
    const all = [...getter(HTMLFormElement, "elements").call(form)];
    const button = all.find((el) => el.type === "submit" || el.type === "image");
    if (button) return button.disabled || button.click();
    const single = ["text", "search", "url", "tel", "email", "password", "number", "date"];
    if (all.filter((el) => el.localName === "input" && single.includes(el.type)).length <= 1) {
      HTMLFormElement.prototype.requestSubmit.call(form);
    }
  };

  const commands = {
    standing: () => {
      const at = active();
      return {
        ...own.seen,
        focused: document.hasFocus(),
        inFrame: Boolean(at) && frames.includes(at.localName),
      };
    },
    aim: (args) => {
      own.aim = args.node === undefined ? null : named(args);
      return commands.standing();
    },
    active: (args, root) => {
      if (root.ownerDocument !== document) throw new Error("gone");
      // From the inside out, because a component can hide what is in it from the page.
      for (let el = root; ; ) {
        const scope = el.getRootNode();
        if (scope.activeElement !== el) return false;
        if (scope === document) return true;
        el = scope.host;
      }
    },
    plain: (args, root) => {
      if (root.ownerDocument !== document) throw new Error("gone");
      const { width, height } = root.getBoundingClientRect();
      let opacity = getComputedStyle(root).visibility === "visible" && width * height > 0 ? 1 : 0;
      for (let el = root; el; el = around(el)) {
        const style = getComputedStyle(el);
        opacity *= Number(style.opacity);
        if (/opacity/.test(style.filter)) opacity = 0;
      }
      return opacity > 0.5;
    },
    name: (args, root) => {
      if (root.nodeType !== Node.ELEMENT_NODE || root.ownerDocument !== document) {
        throw new Error("gone");
      }
      if (own.nodes.size > 100) own.nodes.clear();
      own.nodes.set(args.node, root);
      return true;
    },
    scroll: (args) => {
      named(args).scrollIntoView({ block: args.to, inline: args.to, behavior: "instant" });
      return true;
    },
    middle: (args) => {
      const node = named(args);
      // An element without a box of its own (display: contents) is where its content is.
      const content = document.createRange();
      content.selectNodeContents(node);
      const own = node.getClientRects();
      // Part by part: the middle of a link that wraps may be beside it.
      for (const part of own.length > 0 ? own : content.getClientRects()) {
        const [left, right] = [Math.max(part.left, 0), Math.min(part.right, innerWidth)];
        const [top, bottom] = [Math.max(part.top, 0), Math.min(part.bottom, innerHeight)];
        if (right <= left || bottom <= top || (right - left) * (bottom - top) < 1) continue;
        return { x: (left + right) / 2, y: (top + bottom) / 2 };
      }
      return null;
    },
    over: (args) => overAt(named(args), args),
    outOf: ({ x, y }, root) => {
      const place = placeOf(root);
      return place && { x: place.x + x * place.scaleX, y: place.y + y * place.scaleY };
    },
    into: ({ x, y }, root) => {
      const place = placeOf(root);
      const over = overAt(root, { x, y });
      if (over) return { over };
      return place && { x: (x - place.x) / place.scaleX, y: (y - place.y) / place.scaleY };
    },
    kind: (args) => {
      const field = fieldOf(named(args));
      if (field.isContentEditable) return "editor";
      if (field.localName === "textarea") return "text";
      if (field.localName !== "input") return "other";
      const type = (field.getAttribute("type") ?? "").toLowerCase();
      if (type === "number") return Number.isNaN(Number(args.text)) ? "other" : "text";
      const typed = ["", "email", "password", "search", "tel", "text", "url"];
      return typed.includes(type) ? "text" : "other";
    },
    replace: (args) => {
      const field = fieldOf(named(args));
      field.focus();
      field.select();
      if (active() !== field) return false;
      return args.text === "" && field.value === "" ? true : put(field, args.text);
    },
    selectAll: (args) => {
      const field = fieldOf(named(args));
      field.focus();
      getSelection().selectAllChildren(field);
      return true;
    },
    insert: (args) => {
      const field = fieldOf(named(args));
      // It lost the focus since: take it back, the selection is still there.
      if (!field.contains(active())) field.focus();
      const at = getSelection();
      if (!at.rangeCount || !field.contains(at.anchorNode)) at.selectAllChildren(field);
      return put(field, args.text);
    },
    enter: (args) => {
      const node = fieldOf(named(args));
      node.focus();
      const press = (type) =>
        node.dispatchEvent(
          new KeyboardEvent(type, {
            ...{ key: "Enter", code: "Enter", keyCode: 13, which: 13 },
            ...{ charCode: type === "keypress" ? 13 : 0 },
            ...{ bubbles: true, cancelable: true, composed: true },
          }),
        );
      if (press("keydown") && press("keypress")) defaultEnter(node);
      if (node.isConnected) press("keyup");
      return true;
    },
  };

  return ({ doc, nonce, command, args }, root) => {
    if (!own || own.doc !== document) start();
    if (command === "who") return { ok: { id: own.id, url: location.href, origin: self.origin } };
    if (doc !== own.id) return { gone: true };
    if (!own.answers.has(nonce)) {
      let result;
      try {
        result = { ok: commands[command](args, root) };
      } catch (error) {
        result = error.message === "gone" ? { gone: true } : { error: error.message };
      }
      if (own.answers.size > 20) own.answers.clear();
      own.answers.set(nonce, result);
    }
    return own.answers.get(nonce);
  };
})()`;
