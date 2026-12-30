import { shapeOf } from "./type/layout";
import type { Placed } from "./type/word";

/**
 * What lies over the words: rules under choices and links, and the real buttons that make a phrase
 * something to press. The words themselves are only drawn; these are what a keyboard, a finger and
 * a screen reader meet.
 */
interface Piece {
  line: number;
  left: number;
  right: number;
  /** Where its rule ends: a raised number after it isn't underlined. */
  ruleRight: number;
  y: number;
  size: number;
}
export interface Pressable {
  phrase: string;
  label: string;
  /** Whether it unfolds in place, and is unfolded now; undefined when it does something else. */
  isOpen?: boolean;
  placed: Placed[];
}

/** The pieces of a phrase, one for every line it runs over. */
function piecesOf(words: Placed[]): Piece[] {
  const pieces: Piece[] = [];
  for (const { token, x, y, size, width, line } of words) {
    const last = pieces.at(-1);
    if (last && last.line === line) {
      last.right = x + width;
      if (!token.raised) last.ruleRight = last.right;
    } else {
      const left = x + (token.raised ? 0 : shapeOf(token, size).left * size);
      pieces.push({ line, left, right: x + width, ruleRight: x + width, y, size });
    }
  }
  return pieces;
}

export class Overlay {
  private readonly leaving = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly rules: HTMLElement,
    private readonly hits: HTMLElement,
    private readonly on: {
      press(phrase: string): void;
      hot(phrase: string, isHot: boolean): void;
      /** The button with the focus is gone from the page. */
      lostFocus(): void;
    },
  ) {}

  /** Lines under and through words; `after`: when what is being said has been said, in ms. */
  drawRules(placed: Placed[], after: number, still: boolean): void {
    const wanted = new Map<string, Piece & { kind: string }>();
    for (const [phrase, words] of byPhrase(placed.filter(({ token }) => token.rule)))
      piecesOf(words).forEach((piece, i) => {
        const at = `${Math.round(piece.left)},${Math.round(piece.y)},${Math.round(piece.size)}`;
        wanted.set(`${phrase}:${i}:${at}`, { ...piece, kind: words[0]?.token.rule ?? "" });
      });
    const known = new Set<string>();
    for (const rule of [...this.rules.children] as HTMLElement[]) {
      const id = rule.dataset.id ?? "";
      if (wanted.has(id) && wanted.get(id)?.kind === rule.dataset.kind) known.add(id);
      else if (id) this.dismiss(rule);
    }
    let index = 0;
    for (const [id, piece] of wanted) {
      if (known.has(id)) continue;
      const { kind, size, left, ruleRight, y } = piece;
      const isPicked = kind === "picked";
      const height = isPicked
        ? size * 0.98
        : Math.max(kind === "link" ? 1 : 2, size * (kind === "link" ? 0.014 : 0.03));
      const top = y + size * (isPicked ? -0.76 : kind === "strike" ? -0.27 : 0.2);
      const rule = document.createElement("i");
      Object.assign(rule.dataset, { id, kind });
      rule.style.cssText = `left:${left}px;top:${top}px;width:${Math.max(4, ruleRight - left)}px;height:${height}px`;
      this.rules.append(rule);
      if (!still && !isPicked) {
        const delay = kind === "strike" ? index * 130 : Math.max(0, after - 420) + index * 120;
        rule.animate([{ transform: "scaleX(0)" }, { transform: "none" }], {
          duration: 520,
          delay,
          easing: "cubic-bezier(.6,0,.1,1)",
          fill: "backwards",
        });
      }
      index++;
    }
  }

  /** The buttons, in reading order. One that stays keeps its element, and with it the focus. */
  drawHits(list: Pressable[]): void {
    const wanted = new Set(list.map(({ phrase }) => phrase));
    const known = new Map<string, HTMLElement>();
    for (const button of [...this.hits.children] as HTMLElement[]) {
      const phrase = button.dataset.phrase ?? "";
      if (wanted.has(phrase)) known.set(phrase, button);
      else {
        const hadFocus = button === document.activeElement;
        button.remove();
        if (hadFocus) this.on.lostFocus();
      }
    }
    list.forEach(({ phrase, label, isOpen, placed }, index) => {
      const button = known.get(phrase) ?? this.button(phrase);
      if (this.hits.children[index] !== button) {
        const hadFocus = button === document.activeElement;
        this.hits.insertBefore(button, this.hits.children[index] ?? null);
        if (hadFocus) button.focus({ preventScroll: true });
      }
      button.setAttribute("aria-label", label);
      if (isOpen === undefined) button.removeAttribute("aria-expanded");
      else button.setAttribute("aria-expanded", String(isOpen));
      const boxes = piecesOf(placed).map(({ left, right, y, size }) => ({
        x: left - 6,
        y: y - Math.max(size * 0.78, 30),
        width: right - left + 12,
        height: Math.max(size, 40),
      }));
      const [first, ...others] = boxes;
      if (!first) return;
      button.style.cssText = `left:${first.x}px;top:${first.y}px;width:${first.width}px;height:${first.height}px`;
      button.replaceChildren(
        ...others.map((box) => {
          const part = document.createElement("span");
          part.style.cssText = `left:${box.x - first.x}px;top:${box.y - first.y}px;width:${box.width}px;height:${box.height}px`;
          return part;
        }),
      );
    });
  }

  destroy(): void {
    for (const timer of this.leaving) clearTimeout(timer);
    this.leaving.clear();
  }

  private button(phrase: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.phrase = phrase;
    button.addEventListener("click", () => this.on.press(phrase));
    for (const name of ["pointerenter", "focus"])
      button.addEventListener(name, () => this.on.hot(phrase, true));
    for (const name of ["pointerleave", "blur"])
      button.addEventListener(name, () => this.on.hot(phrase, false));
    return button;
  }
  private dismiss(rule: HTMLElement): void {
    rule.dataset.id = "";
    rule.classList.add("is-gone");
    const timer = setTimeout(() => {
      rule.remove();
      this.leaving.delete(timer);
    }, 260);
    this.leaving.add(timer);
  }
}

export function byPhrase(placed: Placed[]): Map<string, Placed[]> {
  const phrases = new Map<string, Placed[]>();
  for (const word of placed) {
    const { phrase } = word.token;
    if (!phrase) continue;
    const words = phrases.get(phrase);
    if (words) words.push(word);
    else phrases.set(phrase, [word]);
  }
  return phrases;
}
