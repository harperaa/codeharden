import { useLayoutEffect, useRef, useState } from "react";

/**
 * Focus back to what opened a dialog (§13). Radix returns it only to a trigger of its own, and most
 * of ours open from a shortcut, a menu or a store, so focus fell to the top of the page.
 */

/** What closes over the page and takes focus with it when it goes. */
const LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** The last thing focused on the page itself: for a dialog opened from a menu, the menu's button. */
let onPage: Element | null = null;
function note(target: EventTarget | null) {
  if (target instanceof Element && !target.closest(LAYERS)) onPage = target;
}
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => note(event.target));
  // A closing menu hands focus to its button while the dialog it opened already holds it. The
  // dialog takes it straight back, so it only shows as where focus was going.
  document.addEventListener("focusout", (event) => note(event.relatedTarget));
}

/** Its first render is the moment the dialog opens: what has focus then opened it. */
function Opener({ onOpen }: { onOpen: (opener: Element | null) => void }) {
  const [opener] = useState(() => document.activeElement);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the dialog opens.
  useLayoutEffect(() => onOpen(opener), []);
  return null;
}

/** For a dialog's content: `opener` goes among its children, `onCloseAutoFocus` on it. */
export function useReturnFocus(onCloseAutoFocus?: (event: Event) => void) {
  const opener = useRef<Element | null>(null);
  return {
    opener: (
      <Opener
        onOpen={(element) => {
          opener.current = element;
        }}
      />
    ),
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const from = opener.current;
      if (!from || from === document.body) return;
      // The page took it further already: a new page's message box, a dialog opened by this one.
      const moved = document.activeElement !== document.body && document.activeElement !== null;
      const to = from.isConnected ? from : onPage;
      if (moved) event.preventDefault();
      else if (to instanceof HTMLElement && to.isConnected) {
        event.preventDefault();
        to.focus({ preventScroll: true });
      }
    },
  };
}
