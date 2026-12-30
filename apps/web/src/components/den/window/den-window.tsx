import { unseenMarked } from "@codeden/contracts";
import { ArrowLeft, ArrowUpRight, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import type { SettlingCall } from "../live/needs";
import { troubleText } from "../model/trouble";
import { type DecisionParts, decisionParts, type Settling } from "./decision";
import { Pages, type PagesHandle } from "./pages";
import type { DenWindowState, OpenDecision } from "./use-window";
import "./den-window.css";

/** What has a use of its own for Esc, or where text would be lost to it. */
const OWN_ESCAPE = "input, textarea, [contenteditable='true'], .xterm";

/**
 * Everything the Den opens (§13.1): what waits for a decision and doesn't fit the conversation, and
 * any page of CodeDen. It stands over the world, and closing it is being back.
 */
export function DenWindow({
  window: { opened, back, close, leaveFor },
  onClosed,
}: {
  window: DenWindowState;
  /** The keyboard can go back to where one writes. */
  onClosed: () => void;
}) {
  const top = opened.at(-1);
  // While it goes away it still shows what it held.
  const [held, setHeld] = useState(top);
  if (top && top !== held) setHeld(top);
  const shown = top ?? held;
  return (
    <Dialog.Root open={top !== undefined} onOpenChange={(isOpen) => !isOpen && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="den-window-shade" />
        {shown && (
          <Dialog.Content
            className="den-window"
            data-kind={shown.kind}
            data-testid="den-window"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              // On the window itself: no answer is chosen yet, and the arrow keys scroll it.
              event.preventDefault();
              (event.currentTarget as HTMLElement).focus();
            }}
            onEscapeKeyDown={(event) => {
              const at = event.target;
              if (!(at instanceof HTMLElement) || !at.closest(OWN_ESCAPE)) return;
              event.preventDefault();
              if (!at.closest(".xterm")) at.blur();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              onClosed();
            }}
          >
            {shown.kind === "decision" ? (
              <Decision
                key={shown.id}
                shown={shown}
                back={opened.length > 1 ? back : null}
                close={close}
              />
            ) : (
              <Page
                key={shown.id}
                path={shown.path}
                back={opened.length > 1 ? back : null}
                close={close}
                leaveFor={leaveFor}
              />
            )}
          </Dialog.Content>
        )}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="icon-lg" variant="ghost" aria-label="Back" title="Back" onClick={onClick}>
      <ArrowLeft />
    </Button>
  );
}
function CloseButton() {
  return (
    <Dialog.Close asChild>
      <Button size="icon-lg" variant="ghost" aria-label="Close" title="Close (Esc)">
        <X />
      </Button>
    </Dialog.Close>
  );
}

/** Something to decide: what it is, all of it, and the answers below it, always in view. */
function Decision({
  shown,
  back,
  close,
}: {
  shown: OpenDecision;
  back: (() => void) | null;
  close: () => void;
}) {
  const { engine, need } = shown;
  const [isBusy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const isOpen = useSyncExternalStore(engine.subscribe, () => engine.isOpen(need.id));
  const isThere = useRef(true);
  useEffect(() => {
    isThere.current = true;
    return () => {
      isThere.current = false;
    };
  }, []);
  const settle = async (call: SettlingCall, said: string) => {
    setBusy(true);
    setTrouble(null);
    try {
      await engine.decide(need.id, call, said);
      close();
      return true;
    } catch (reason) {
      const trouble = troubleText("That didn't go through.", reason);
      // Closed meanwhile: then it is said where they are.
      if (!isThere.current) engine.note(`${trouble} You said: ${said}.`);
      setTrouble(trouble);
      setBusy(false);
      return false;
    }
  };
  const deciding: Settling = { settle, isBusy };
  const { kind, title, body, foot, isWide }: DecisionParts = decisionParts(shown, deciding);
  const isGone = !isOpen && !isBusy;
  return (
    <div className="contents" data-wide={isWide || undefined}>
      <header className="flex items-start gap-3 px-6 pt-5 pb-4 sm:px-8 sm:pt-7">
        {back && <BackButton onClick={back} />}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <span aria-hidden className="size-2 rounded-full bg-primary" />
            {kind}
          </p>
          <Dialog.Title className="mt-1.5 text-xl leading-snug font-semibold tracking-tight text-pretty wrap-anywhere">
            {unseenMarked(title)}
          </Dialog.Title>
        </div>
        <CloseButton />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-7 scroll-thin sm:px-8">
        {body}
      </div>
      {trouble && (
        <p role="alert" className="px-6 pb-3 text-sm text-destructive sm:px-8">
          {trouble}
        </p>
      )}
      {isGone ? (
        <footer className="flex items-center gap-4 border-t border-foreground/10 px-6 py-4 text-sm text-muted-foreground sm:px-8">
          <span role="status">This was settled in the meantime.</span>
          <Button size="lg" variant="outline" className="ml-auto h-11 px-4.5" onClick={close}>
            Close
          </Button>
        </footer>
      ) : (
        <footer className="border-t border-foreground/10 px-6 py-4 empty:hidden sm:px-8">
          {foot}
        </footer>
      )}
    </div>
  );
}

/** A page of CodeDen as it is, in a frame that takes you back. */
function Page({
  path,
  back,
  close,
  leaveFor,
}: {
  path: string;
  back: (() => void) | null;
  close: () => void;
  leaveFor: (path: string) => void;
}) {
  const pages = useRef<PagesHandle>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const goBack = () => {
    if (!pages.current?.back()) back?.();
  };
  return (
    <>
      <Dialog.Title className="sr-only">A page of CodeDen</Dialog.Title>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
        {(canGoBack || back) && <BackButton onClick={goBack} />}
        <Button
          variant="ghost"
          className="ml-auto h-9 text-muted-foreground"
          onClick={() => leaveFor(pages.current?.path ?? path)}
        >
          Open full app <ArrowUpRight />
        </Button>
        <CloseButton />
      </div>
      <div className="min-h-0 flex-1">
        <Pages ref={pages} path={path} onMoved={setCanGoBack} onDen={close} />
      </div>
    </>
  );
}
