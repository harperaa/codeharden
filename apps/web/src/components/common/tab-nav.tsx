import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Scrolls the open tab into view on a phone; a stable ref callback, so it runs only then. */
function reveal(el: HTMLElement | null) {
  el?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const tab =
  "relative flex h-10 shrink-0 items-center gap-1.5 px-0.5 text-[13px] whitespace-nowrap transition-colors outline-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11";

/** A row of labelled destinations under a page's title. They are links, so each has an address. */
export function TabNav({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav
      aria-label={label}
      className="flex shrink-0 gap-5 overflow-x-auto overflow-y-hidden border-b border-border px-4 [scrollbar-width:none] sm:px-6"
    >
      {children}
    </nav>
  );
}

export function TabLink({
  link,
  active,
  count,
  children,
}: {
  link: LinkProps;
  active: boolean;
  /** Things that wait on you there. */
  count?: number;
  children: ReactNode;
}) {
  return (
    <Link
      {...link}
      ref={active ? reveal : undefined}
      // The router marks loosely matching links as current too; only the open tab is.
      activeOptions={{ exact: true, includeSearch: true }}
      aria-current={active ? "page" : undefined}
      className={cn(
        tab,
        active
          ? "font-medium text-foreground after:bg-primary"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
      {/* Read out as two words. */ " "}
      {count ? (
        <span
          className="text-xs text-status-waiting tabular-nums"
          title={`${count} waiting on you`}
        >
          {count}
        </span>
      ) : null}
    </Link>
  );
}
