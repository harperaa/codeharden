import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useUnsaved } from "@/stores/unsaved";
import type { SettlingCall } from "../live/needs";
import { guardPresses } from "../talk/guard-presses";

/** One way to settle it, and what the person says by it. */
export interface Choice {
  label: string;
  call: SettlingCall;
  look?: "main" | "quiet";
  /** Why it can't be chosen right now. */
  held?: string | null;
}

/** The answer in the person's own words: what should be different. */
export interface InWords {
  label: string;
  placeholder: string;
  /** Where what is typed is kept until it is sent. */
  draft: string;
  /** Null while there is too little to send. */
  call: (words: string) => SettlingCall | null;
  max?: number;
}

/** Answers with `call`; false when it didn't get through, and the window says why. */
export type Settle = (call: SettlingCall, said: string) => Promise<boolean>;

const LOOKS = { main: "default", quiet: "ghost", other: "outline" } as const;

/**
 * The answers at the foot of the window, always in view. A second press of the hand that opened
 * the window counts for nothing (`guardPresses`).
 */
export function Decide({
  choices,
  inWords,
  isBusy,
  onSettle,
  children,
}: {
  choices: readonly Choice[];
  inWords?: InWords;
  isBusy: boolean;
  onSettle: Settle;
  /** Stands at the end of the row. */
  children?: ReactNode;
}) {
  const [isWriting, setWriting] = useState(false);
  const held = choices.find((c) => c.held)?.held;
  if (inWords && isWriting)
    return (
      <Write inWords={inWords} isBusy={isBusy} onSettle={onSettle} back={() => setWriting(false)} />
    );
  return (
    <Row>
      {choices.map(({ label, call, look, held }) => (
        <Button
          key={label}
          size="lg"
          variant={LOOKS[look ?? "other"]}
          className="h-11 px-4.5"
          disabled={isBusy || !!held}
          onClick={() => void onSettle(call, label)}
        >
          {label}
        </Button>
      ))}
      {inWords && (
        <Button
          size="lg"
          variant="outline"
          className="h-11 px-4.5"
          disabled={isBusy}
          onClick={() => setWriting(true)}
        >
          {inWords.label}
        </Button>
      )}
      {held && <span className="text-sm text-muted-foreground">{held}</span>}
      {children}
    </Row>
  );
}

function Row({ children }: { children: ReactNode }) {
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (group.current) guardPresses(group.current).arrive();
  }, []);
  return (
    <div ref={group} className="flex flex-wrap items-center gap-2">
      {children}
    </div>
  );
}

function Write({
  inWords,
  isBusy,
  onSettle,
  back,
}: {
  inWords: InWords;
  isBusy: boolean;
  onSettle: Settle;
  back: () => void;
}) {
  const { label, placeholder, draft, max } = inWords;
  // The same place as in the full app's card, which may have been written in before.
  const { value, set, drop } = useUnsaved<string | null>(draft, null);
  const words = value ?? "";
  const call = inWords.call(words.trim());
  const send = async () => {
    if (call && !isBusy && (await onSettle(call, words.trim() || label))) drop();
  };
  return (
    <div className="space-y-3">
      <Textarea
        autoFocus
        value={words}
        maxLength={max}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          void send();
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        className="max-h-48 min-h-24 text-base"
      />
      <div className="flex items-center gap-2">
        <Button size="lg" className="h-11 px-4.5" disabled={isBusy || !call} onClick={send}>
          {label}
        </Button>
        <Button size="lg" variant="ghost" className="h-11 px-4.5" disabled={isBusy} onClick={back}>
          Back
        </Button>
      </div>
    </div>
  );
}
