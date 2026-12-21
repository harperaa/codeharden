import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => cleanup());

// `findBy*` and `waitFor` wait up to 5 s (not 1 s): a busy machine renders slowly.
configure({ asyncUtilTimeout: 5_000 });

// jsdom lacks these browser APIs used by layout code.
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
// CodeMirror measures text ranges (the prompt editor on full pages).
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () =>
    ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
}
// The composer shows a pasted image as a thumbnail from an object URL. jsdom has none, and the
// test runner's own stand-in can't read a jsdom File's bytes (it throws), so a URL of its own is
// given wherever that one fails.
{
  const own = typeof URL.createObjectURL === "function" ? URL.createObjectURL.bind(URL) : null;
  let next = 0;
  URL.createObjectURL = (object) => {
    try {
      if (own) return own(object);
    } catch {
      // Falls through to a test URL.
    }
    next += 1;
    return `blob:test/${next}`;
  };
}
if (typeof URL.revokeObjectURL !== "function") {
  URL.revokeObjectURL = () => {};
}
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
