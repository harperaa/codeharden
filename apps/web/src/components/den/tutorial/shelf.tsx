import type { Tutorial } from "@codeden/contracts";
import { ArrowUpRight } from "lucide-react";
import { platform } from "@/lib/platform";
import { openApp } from "./app-window";

/** The newest issue or pull request, on GitHub or in CodeDen itself, else the repository. */
function newest(t: Tutorial): { label: string; url: string } | null {
  for (const m of t.moments.toReversed())
    switch (m.kind) {
      case "repository_created":
      case "repository_connected":
        return { label: m.repository, url: m.url };
      case "filed":
      case "found":
        return { label: `Issue #${m.number}`, url: m.url };
      case "reviewing":
      case "merged":
        return { label: `Pull request #${m.number}`, url: m.url };
    }
  return null;
}

const link =
  "flex min-h-10 cursor-pointer items-center gap-1 rounded-md px-2 text-[13px] text-foreground/80 underline-offset-4 [text-shadow:0_0_12px_var(--background),0_0_4px_var(--background)] hover:text-foreground hover:underline";

/**
 * What the guide is talking about, one tap away while the tutorial goes on: the app, and the
 * newest issue or pull request. Every world has the same two quiet links in the same corner.
 */
export function Shelf({
  tutorial,
  onTrouble,
}: {
  tutorial: Tutorial;
  onTrouble: (text: string) => void;
}) {
  const page = newest(tutorial);
  if (tutorial.status !== "active" || (!tutorial.appUrl && !page)) return null;
  return (
    <nav
      aria-label="From the tutorial"
      className="absolute top-1.5 left-4 z-10 flex animate-in items-center gap-1 fade-in duration-700 motion-reduce:animate-none"
      data-testid="tutorial-shelf"
    >
      {tutorial.appUrl && (
        <button
          type="button"
          className={link}
          onClick={() => {
            const trouble = openApp(tutorial.appUrl);
            if (trouble) onTrouble(trouble);
          }}
        >
          Your app <ArrowUpRight aria-hidden className="size-3.5" />
        </button>
      )}
      {page && (
        <button type="button" className={link} onClick={() => platform.openExternal(page.url)}>
          {page.label} <ArrowUpRight aria-hidden className="size-3.5" />
        </button>
      )}
    </nav>
  );
}
