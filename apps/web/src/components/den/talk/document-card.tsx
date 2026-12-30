import { Check, ChevronDown, Code, Copy, FileText } from "lucide-react";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { Markdown } from "@/components/thread/markdown";
import { platform } from "@/lib/platform";
import type { DenDocument } from "../model/documents";
import { withoutHtml } from "./as-text";
import { OnError } from "./on-error";
import "./document-card.css";

/** Closed, it shows this much of the window's height, and never more than these pixels. */
const PREVIEW = { share: 0.4, most: 380 };
/** What is only this much longer is shown whole: opening it would hardly show more. */
const SLACK = 96;
const COPIED_MS = 1600;
const OPEN_MS = 260;

/**
 * A document or some code that the agent wrote into its reply, as a block of its own: its title, the
 * beginning of it, and all of it once it is opened. It fills while the agent still writes.
 */
export function DocumentCard({
  document: shown,
  onToggle,
}: {
  document: DenDocument;
  /** It was opened or closed, and has its new height. */
  onToggle?: () => void;
}) {
  const { kind, title, text, isComplete } = shown;
  const [isOpen, setOpen] = useState(false);
  /** How high it is while it is closed; null when all of it fits. */
  const [preview, setPreview] = useState<number | null>(null);
  const card = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const heightBefore = useRef(0);
  const id = useId();
  const isCode = kind === "code";
  const name = title || (isCode ? "Code" : "Document");

  const toggle = () => {
    heightBefore.current = card.current?.offsetHeight ?? 0;
    setOpen(!isOpen);
  };
  /** The keyboard reached a link that the closed block may hide. */
  const reached = useEffectEvent(({ target }: FocusEvent) => {
    const isSeen = preview === null || isOpen;
    if (!isSeen && target instanceof Element && target.matches(":focus-visible")) toggle();
  });
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => {
      const height = Math.round(Math.min(window.innerHeight * PREVIEW.share, PREVIEW.most));
      setPreview(element.offsetHeight > height + SLACK ? height : null);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    element.addEventListener("focusin", reached);
    return () => {
      sizes.disconnect();
      element.removeEventListener("focusin", reached);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it is opened or closed
  useLayoutEffect(() => {
    const element = card.current;
    if (!element || !heightBefore.current) return;
    const more = element.offsetHeight - heightBefore.current;
    const isStill = element.closest<HTMLElement>("[data-world]")?.dataset.motion === "reduced";
    // It has its height at once, so nothing around it moves twice; what is new comes into view.
    if (more > 0 && !isStill)
      element.animate(
        [{ clipPath: `inset(0 0 ${more}px round 14px)` }, { clipPath: "inset(0 round 14px)" }],
        { duration: OPEN_MS, easing: "cubic-bezier(.2, .8, .2, 1)" },
      );
    onToggle?.();
  }, [isOpen]);

  const isLong = preview !== null;
  const isClosed = isLong && !isOpen;
  const label = (
    <>
      {isCode ? <Code aria-hidden /> : <FileText aria-hidden />}
      <span>{name}</span>
      {!isComplete && <span className="den-document-writing">Writing…</span>}
    </>
  );
  return (
    <section
      ref={card}
      className="den-document"
      data-state={isClosed ? "closed" : "open"}
      aria-label={name}
    >
      <div className="den-document-head">
        {isLong ? (
          <button
            type="button"
            className="den-document-name"
            aria-expanded={isOpen}
            aria-controls={id}
            onClick={toggle}
          >
            {label}
          </button>
        ) : (
          <div className="den-document-name">{label}</div>
        )}
        {isComplete && <CopyButton text={shown.source} />}
      </div>
      <div
        id={id}
        className="den-document-body"
        style={isClosed ? { ["--document-preview" as string]: `${preview}px` } : undefined}
      >
        <div ref={content} className="den-document-text">
          {isCode ? (
            <pre className="den-document-code">{text}</pre>
          ) : (
            <OnError show={<div className="den-document-plain">{text}</div>}>
              <Markdown streaming={!isComplete}>{withoutHtml(text)}</Markdown>
            </OnError>
          )}
        </div>
      </div>
      {isLong && (
        <button
          type="button"
          className="den-document-more"
          aria-hidden
          tabIndex={-1}
          onClick={toggle}
        >
          {isOpen ? "Show less" : "Show all"}
          <ChevronDown aria-hidden />
        </button>
      )}
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const [result, setResult] = useState<"Copied" | "Couldn't copy" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <button
      type="button"
      className="den-document-copy"
      onClick={() => {
        void platform
          .writeClipboard(text)
          .then((isCopied) => setResult(isCopied ? "Copied" : "Couldn't copy"));
      }}
    >
      {result === "Copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{result ?? "Copy"}</span>
    </button>
  );
}
