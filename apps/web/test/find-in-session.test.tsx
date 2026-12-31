import type { TranscriptSearchHit } from "@codeden/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShortcutList } from "@/components/shell/shortcuts";
import { FindInSession } from "@/components/thread/find/find-in-session";
import { findCount } from "@/components/thread/find/use-find-matches";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { sessions } from "@/lib/api/mock/fixtures/sessions";
import { SessionPage } from "@/routes/session";
import { useFindInSessionStore } from "@/stores/find-in-session";
import { useLayoutStore } from "@/stores/layout";
import { useTranscriptsStore } from "@/stores/transcripts";
import { renderWithClient } from "./utils";

const checkout = sessions.find((s) => s.id === "s-checkout");
if (!checkout) throw new Error("No s-checkout in the mock");
const session = checkout;

const openWithKey = (target: Element | Window = window) =>
  fireEvent.keyDown(target, { key: "f", code: "KeyF", ctrlKey: true });
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Find in session" });
const bar = () => screen.queryByTestId("find-in-session");
const type = (q: string) => fireEvent.change(field(), { target: { value: q } });
const press = (key: string, more: object = {}) => fireEvent.keyDown(field(), { key, ...more });
const status = () => screen.getByTestId("find-in-session").querySelector('[role="status"]');

const hit = (n: number, more: Partial<TranscriptSearchHit> = {}): TranscriptSearchHit => ({
  sessionId: session.id,
  threadId: "t-checkout",
  itemId: `i${n}`,
  anchorItemId: `i${n}`,
  kind: "assistant_message",
  snippet: [],
  ts: "2026-11-07T10:00:00.000Z",
  ...more,
});
const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => hit(from + i));

/** The bar by itself over a client whose search returns these pages, one per cursor. */
function renderBar(pages: TranscriptSearchHit[][]) {
  const client = createMockClient();
  const search = vi.fn<CodeDenClient["searchTranscripts"]>(async ({ q, cursor }) => {
    const at = Number(cursor ?? 0);
    const nextCursor = at + 1 < pages.length ? String(at + 1) : null;
    return { query: q, hits: pages[at] ?? [], nextCursor };
  });
  client.searchTranscripts = search;
  const onFound = vi.fn();
  renderWithClient(<FindInSession session={session} onFound={onFound} />, client);
  openWithKey();
  return { client, search, onFound };
}

// jsdom has no scrolling, which the transcript does.
Element.prototype.scrollTo ??= () => {};

beforeEach(() => {
  useFindInSessionStore.setState({ sessionId: null });
  useTranscriptsStore.setState({ byId: {}, current: {} });
  useLayoutStore.setState({ childThread: null });
});
afterEach(() => vi.restoreAllMocks());

describe("find in session: the count and stepping", () => {
  it("only gives a total that is known", () => {
    expect(findCount(2, 17, false)).toBe("3 of 17");
    expect(findCount(2, 100, true)).toBe("3 of 100+");
  });

  it("starts at the newest match and steps with Enter, Shift+Enter, the arrows and the buttons", async () => {
    const { search, onFound } = renderBar([range(0, 3)]);
    type("webhook");
    await waitFor(() => expect(status()?.textContent).toBe("1 of 3"));
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ q: "webhook", sessionId: session.id }),
    );
    await waitFor(() => expect(onFound).toHaveBeenLastCalledWith("i0"));
    press("Enter");
    expect(status()?.textContent).toBe("2 of 3");
    press("ArrowUp");
    expect(status()?.textContent).toBe("3 of 3");
    await waitFor(() => expect(onFound).toHaveBeenLastCalledWith("i2"));
    // Everything is loaded: round to the newest, and back.
    press("Enter");
    expect(status()?.textContent).toBe("1 of 3");
    press("Enter", { shiftKey: true });
    expect(status()?.textContent).toBe("3 of 3");
    press("ArrowDown");
    expect(status()?.textContent).toBe("2 of 3");
    fireEvent.click(screen.getByRole("button", { name: "Older match" }));
    expect(status()?.textContent).toBe("3 of 3");
    fireEvent.click(screen.getByRole("button", { name: "Newer match" }));
    expect(status()?.textContent).toBe("2 of 3");
  });

  it("goes to the only match again", async () => {
    const { onFound } = renderBar([range(0, 1)]);
    type("webhook");
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(1));
    press("Enter");
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(2));
    expect(status()?.textContent).toBe("1 of 1");
  });

  it("says 100+ while there are more, and loads the next page when stepping past the loaded ones", async () => {
    const { search } = renderBar([range(0, 100), range(100, 5)]);
    type("webhook");
    await waitFor(() => expect(status()?.textContent).toBe("1 of 100+"));
    // The oldest isn't known yet, so there is nothing to go round to.
    press("Enter", { shiftKey: true });
    expect(status()?.textContent).toBe("1 of 100+");
    for (let i = 0; i < 99; i++) press("Enter");
    expect(status()?.textContent).toBe("100 of 100+");
    expect(search).toHaveBeenCalledTimes(1);
    press("Enter");
    await waitFor(() => expect(status()?.textContent).toBe("101 of 105"));
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("goes on by itself past short and empty pages", async () => {
    renderBar([[], range(0, 2), [], range(2, 1)]);
    type("webhook");
    await waitFor(() => expect(status()?.textContent).toBe("1 of 3"));
  });

  it("says when nothing matches", async () => {
    const { onFound } = renderBar([[]]);
    type("zzz");
    await waitFor(() => expect(status()?.textContent).toBe("No matches"));
    expect(onFound).not.toHaveBeenCalled();
  });

  it("says when the search failed, and Enter tries again", async () => {
    const { search } = renderBar([range(0, 1)]);
    search.mockRejectedValueOnce(new Error("offline"));
    type("webhook");
    await waitFor(() => expect(status()?.textContent).toBe("Search failed"));
    press("Enter");
    await waitFor(() => expect(status()?.textContent).toBe("1 of 1"));
  });

  it("loads the turns back to a match that isn't loaded, then goes to it", async () => {
    const { client, onFound } = renderBar([[hit(0, { itemId: "ck-sub", anchorItemId: "ck-sub" })]]);
    const load = vi.spyOn(client, "getSessionSnapshot");
    type("webhook");
    await waitFor(() => expect(onFound).toHaveBeenCalledWith("ck-sub"));
    expect(load).toHaveBeenCalledWith(session.id, expect.objectContaining({ item: "ck-sub" }));
    expect(useTranscriptsStore.getState().byId[session.id]?.items["ck-sub"]).toBeTruthy();
    // Loaded now: going there again asks for nothing.
    press("Enter");
    await waitFor(() => expect(onFound).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("opens a subagent's thread at the match, beside its card", async () => {
    const inside = { threadId: "t-checkout-review", itemId: "rv-5", anchorItemId: "ck-sub" };
    const { onFound } = renderBar([[hit(0, inside)]]);
    type("webhook");
    await waitFor(() => expect(onFound).toHaveBeenCalledWith("ck-sub"));
    expect(useLayoutStore.getState().childThread).toEqual({
      sessionId: session.id,
      threadId: "t-checkout-review",
      focusItemId: "rv-5",
    });
  });
});

describe("find in session: opening and closing", () => {
  it("opens with Ctrl+F in a session, finds, and gives the keyboard back on Escape", async () => {
    renderWithClient(<SessionPage sessionId="s-checkout" />, createMockClient(), {
      withRouter: true,
    });
    const composer = await waitFor(() => {
      const found = document.querySelector("textarea");
      if (!found) throw new Error("No message box yet");
      return found;
    });
    composer.focus();
    expect(openWithKey(composer)).toBe(false);
    expect(document.activeElement).toBe(field());
    type("setTotal");
    await waitFor(() => expect(status()?.textContent).toMatch(/^1 of \d+$/));
    // Again: back in the field, with the text selected to type over.
    composer.focus();
    openWithKey(composer);
    expect(document.activeElement).toBe(field());
    expect(field().selectionEnd).toBe("setTotal".length);
    press("Escape");
    expect(bar()).toBeNull();
  });

  it("gives the keyboard back to what had it", () => {
    const { container } = render(<input aria-label="before" />);
    const before = container.querySelector("input");
    before?.focus();
    renderBar([[]]);
    expect(document.activeElement).toBe(field());
    press("Escape");
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it("opens from the thread's menu, with the keyboard in the field", async () => {
    renderWithClient(<SessionPage sessionId="s-checkout" />, createMockClient(), {
      withRouter: true,
    });
    fireEvent.keyDown(await screen.findByRole("button", { name: "More" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Find in session/ }));
    await waitFor(() => expect(bar()).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it("leaves the key alone without a session, in a terminal or editor, and behind a dialog", () => {
    // `fireEvent` answers true when nothing prevented the default: the browser's find opens.
    expect(openWithKey()).toBe(true);
    renderWithClient(
      <>
        <FindInSession session={session} onFound={() => {}} />
        <div className="xterm">
          <textarea aria-label="terminal" />
        </div>
        <div className="cm-editor">
          <textarea aria-label="editor" />
        </div>
      </>,
    );
    expect(openWithKey(screen.getByLabelText("terminal"))).toBe(true);
    expect(openWithKey(screen.getByLabelText("editor"))).toBe(true);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.dataset.state = "open";
    document.body.append(dialog);
    expect(openWithKey()).toBe(true);
    dialog.remove();
    expect(bar()).toBeNull();
    expect(openWithKey()).toBe(false);
    expect(bar()).not.toBeNull();
  });

  it("is in the list of shortcuts the help dialog and Settings show", () => {
    render(<ShortcutList />);
    expect(screen.getByText("Find in session")).toBeTruthy();
  });
});
