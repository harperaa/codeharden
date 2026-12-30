import { AnswerGuard } from "../model/answer-guard";

export interface PressGuard {
  /**
   * Other answers have just appeared in the group. `data-arriving` is on it until they count.
   * `later`: they are only there that many milliseconds from now. `isSame`: they belong to the same
   * question, drawn again or in another place.
   */
  arrive(later?: number, isSame?: boolean): void;
  /** What is there now counts at once. */
  open(): void;
}

export interface GuardOptions {
  /** Which buttons in the group are guarded. */
  isAnswer?: (button: HTMLElement) => boolean;
  /** Whether something has to happen before this one may be pressed. */
  holds?: (button: HTMLElement) => boolean;
  /** Such a one was pressed: say what has to happen. */
  held?: () => void;
  /** How long they are only there to be seen, in milliseconds. */
  settle?: number;
}

/**
 * Stops presses on buttons that must not count yet, by mouse, touch or key, before any of their own
 * listeners hears of them. `group`: what the buttons are in, or the one button itself.
 */
export function guardPresses(
  group: HTMLElement,
  { isAnswer = () => true, holds, held, settle }: GuardOptions = {},
): PressGuard {
  const guard = new AnswerGuard(undefined, settle);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answerAt = ({ target }: Event) => {
    const button = target instanceof Element ? target.closest<HTMLElement>("button") : null;
    return button && isAnswer(button) ? button : null;
  };
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const show = () => {
    clearTimeout(timer);
    if (guard.isReady) delete group.dataset.arriving;
    else {
      group.dataset.arriving = "";
      timer = setTimeout(show, 60);
    }
  };

  group.addEventListener("pointerdown", (event) => answerAt(event) && guard.press(), true);
  // A press that doesn't count doesn't take the keyboard there either: Enter would come next.
  group.addEventListener(
    "mousedown",
    (event) => answerAt(event) && !guard.isReady && event.preventDefault(),
    true,
  );
  group.addEventListener(
    "keydown",
    (event) => {
      if ((event.key !== "Enter" && event.key !== " ") || !answerAt(event)) return;
      // A key that is held down presses once, not every answer that comes along.
      if (event.repeat) stop(event);
      else guard.press();
    },
    true,
  );
  group.addEventListener(
    "click",
    (event) => {
      const button = answerAt(event);
      if (!button) return;
      if (!guard.accepts()) {
        stop(event);
        show();
      } else if (holds?.(button)) {
        stop(event);
        held?.();
      }
    },
    true,
  );
  return {
    arrive(later, isSame) {
      guard.arrive(later, isSame);
      show();
    },
    open() {
      guard.open();
      show();
    },
  };
}
