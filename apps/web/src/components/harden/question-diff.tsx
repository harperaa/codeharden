import { cn } from "@/lib/utils";

const tone = (line: string) => {
  if (line.startsWith("+")) return "bg-status-done/10 text-foreground";
  if (line.startsWith("-")) return "bg-destructive/10 text-foreground";
  return "text-muted-foreground";
};

/**
 * The changed lines a question is about (`UserQuestion.hardenDiff`), all of them: long lines wrap
 * and a long change scrolls, so nothing the person agrees to is cut off. Folded once answered.
 */
export function QuestionDiff({ diff, folded }: { diff: string | undefined; folded?: boolean }) {
  if (!diff) return null;
  const lines = (
    <section
      aria-label="Changed lines"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: so the keyboard can scroll it.
      tabIndex={0}
      className="max-h-96 overflow-y-auto rounded-lg border border-border bg-muted/30 py-1 font-mono text-2xs"
    >
      {diff.split("\n").map((line, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines never change.
          key={i}
          className={cn("min-h-4 px-2.5 whitespace-pre-wrap wrap-anywhere", tone(line))}
        >
          {line}
        </div>
      ))}
    </section>
  );
  if (!folded) return lines;
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-2xs text-muted-foreground">Changed lines</summary>
      {lines}
    </details>
  );
}
