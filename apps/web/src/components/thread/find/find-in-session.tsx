import type { Session } from "@codeden/contracts";
import { ArrowDown, ArrowUp, Loader2, Search, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { IconAction } from "@/components/common/icon-action";
import { matchesCombo, shortcut } from "@/lib/shortcuts";
import { useComposerStore } from "@/stores/composer";
import { useFindInSessionStore } from "@/stores/find-in-session";
import { useFindMatches } from "./use-find-matches";
import { useGoToHit } from "./use-go-to-hit";

/** Where Ctrl/Cmd+F is the terminal's or the editor's own key. */
const OWN_FIND = ".xterm, .cm-editor";
const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/**
 * Find in the open session (§13): Ctrl/Cmd+F or the thread's menu opens a bar over the
 * transcript that searches the whole session on the server, not just the rows on screen.
 * `onFound` gets the item to show. Bound here rather than with the app-wide shortcuts, so the key
 * stays the browser's on pages without a session.
 */
export function FindInSession({
  session,
  onFound,
}: {
  session: Session;
  onFound: (itemId: string) => void;
}) {
  const open = useFindInSessionStore((s) => s.sessionId === session.id);
  const place = useRef<HTMLDivElement>(null);
  const sessionId = session.id;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || !matchesCombo(e, shortcut("find").combo)) return;
      if (e.target instanceof Element && e.target.closest(OWN_FIND)) return;
      // Not behind a dialog, unless this thread is in it (the Den's window).
      const dialogs = [...document.querySelectorAll(OPEN_DIALOG)];
      if (dialogs.some((d) => !d.contains(place.current))) return;
      e.preventDefault();
      useFindInSessionStore.getState().open(sessionId);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sessionId]);

  // Left with the bar open: it isn't there on the way back.
  useEffect(
    () => () => {
      const find = useFindInSessionStore.getState();
      if (find.sessionId === sessionId) find.close();
    },
    [sessionId],
  );

  return (
    <div ref={place} className="shrink-0">
      {open && <FindBar session={session} onFound={onFound} />}
    </div>
  );
}

function FindBar({ session, onFound }: { session: Session; onFound: (itemId: string) => void }) {
  const [q, setQ] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // What had the keyboard before the bar, to give it back.
  const [before] = useState(() => document.activeElement);
  const asked = useFindInSessionStore((s) => s.asked);
  const matches = useFindMatches(session.id, q);
  const { go, loading } = useGoToHit(session, onFound);
  const { hit, steps } = matches;

  // biome-ignore lint/correctness/useExhaustiveDependencies: every request to open it, repeated ones too.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [asked]);

  // By id, not by object: a loaded page makes new hit objects. `steps` goes to the same one again.
  const latest = useRef(hit);
  latest.current = hit;
  const hitId = hit?.itemId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the match to go to, and each step.
  useEffect(() => {
    if (latest.current) void go(latest.current);
  }, [hitId, steps]);

  const close = () => {
    useFindInSessionStore.getState().close();
    if (before instanceof HTMLElement && before !== document.body && before.isConnected)
      before.focus({ preventScroll: true });
    else useComposerStore.getState().focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Enter and Escape belong to an input method while it composes.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  const onFieldKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const older = e.key === "ArrowUp" || (e.key === "Enter" && !e.shiftKey);
    const newer = e.key === "ArrowDown" || (e.key === "Enter" && e.shiftKey);
    if (!older && !newer) return;
    e.preventDefault();
    if (older) matches.older();
    else matches.newer();
  };

  const busy = matches.searching || loading;
  const status = matches.error ? "Search failed" : matches.none ? "No matches" : matches.count;
  return (
    // Escape closes it from any of its controls.
    <search
      aria-label="Find in session"
      data-testid="find-in-session"
      onKeyDown={onKeyDown}
      className="flex items-center gap-1.5 border-b border-border bg-background px-3 py-1.5 sm:px-5"
    >
      {busy ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      ) : (
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <input
        ref={field}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onFieldKeyDown}
        maxLength={200}
        placeholder="Find in session"
        aria-label="Find in session"
        autoComplete="off"
        spellCheck={false}
        className="h-7 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-[13px]"
      />
      <span
        role="status"
        title={matches.error?.message}
        className="shrink-0 text-xs text-muted-foreground tabular-nums"
      >
        {status}
      </span>
      <IconAction
        label="Older match"
        hint="Older match (Enter)"
        onClick={matches.older}
        disabled={!hit}
      >
        <ArrowUp />
      </IconAction>
      <IconAction
        label="Newer match"
        hint="Newer match (Shift+Enter)"
        onClick={matches.newer}
        disabled={!hit}
      >
        <ArrowDown />
      </IconAction>
      <IconAction label="Close find" hint="Close (Esc)" onClick={close}>
        <X />
      </IconAction>
    </search>
  );
}
