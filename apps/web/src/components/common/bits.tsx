import type { GitHubIssueRef, GitHubPrRef } from "@codeden/contracts";
import { CircleDot, GitMerge, GitPullRequest, GitPullRequestDraft } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { providerHue, providerLogo } from "./provider-logos";

/** Names a small group in a sidebar or panel. */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("text-xs font-medium text-muted-foreground", className)}>{children}</div>
  );
}

/** Heads a section of a page: its name, how many things are in it and what you can do with them. */
export function SectionHeading({
  children,
  count,
  attention,
  action,
  className,
}: {
  children: ReactNode;
  count?: number;
  /** The count is things that wait on you. */
  attention?: boolean;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-1 flex min-h-8 items-center gap-2", className)}>
      <h2 className="shrink-0 text-sm font-semibold">{children}</h2>
      {count !== undefined && count > 0 && (
        <span
          className={cn(
            "text-sm tabular-nums",
            attention ? "text-status-waiting" : "text-muted-foreground",
          )}
        >
          {count}
        </span>
      )}
      {action && (
        <div className="ml-auto flex min-w-0 items-center gap-1 text-[13px]">{action}</div>
      )}
    </div>
  );
}

/**
 * Rows of a flat list. The hairlines keep to the column, so text lines up with the heading above;
 * the highlight under the pointer reaches a little past it.
 */
export const rowList = "divide-y divide-border/70 border-t border-border/70";
export const listRow =
  "relative -mx-2 flex min-h-13 min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-[13.5px] transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/** Centered empty state with an icon tile. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-col items-center justify-center gap-2 p-8 text-center", className)}
    >
      <div className="mb-1 flex size-10 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground shadow-xs [&_svg]:size-[18px]">
        {icon}
      </div>
      <p className="text-sm font-medium">{title}</p>
      {children && (
        <div className="max-w-72 text-xs leading-relaxed text-muted-foreground">{children}</div>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/**
 * Provider mark: the provider's logo when one is bundled, otherwise a monogram tile.
 * Decorative only; behaviour never depends on the id.
 */
export function ProviderMark({ provider, className }: { provider: string; className?: string }) {
  const Logo = providerLogo(provider);
  if (Logo) {
    return (
      <span
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center text-foreground",
          className,
        )}
        aria-hidden
      >
        <Logo className="size-full" />
      </span>
    );
  }
  const hue = providerHue(provider);
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] text-3xs font-semibold uppercase",
        className,
      )}
      style={{
        background: `oklch(0.72 0.12 ${hue} / 0.18)`,
        color: `oklch(0.72 0.14 ${hue})`,
      }}
      aria-hidden
    >
      {provider.charAt(0)}
    </span>
  );
}

/** GitHub issue badge: `#142`. */
export function IssueBadge({ issue, className }: { issue: GitHubIssueRef; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center gap-1 rounded-full border border-border px-1.5 font-mono text-3xs text-muted-foreground tabular-nums",
        className,
      )}
      title={issue.title}
    >
      <CircleDot className="size-2.5 text-status-done" />
      {issue.number}
    </span>
  );
}

const prIcon = {
  draft: GitPullRequestDraft,
  open: GitPullRequest,
  merged: GitMerge,
  closed: GitPullRequest,
};
const prColor = {
  draft: "text-muted-foreground",
  open: "text-status-done",
  merged: "text-chart-4",
  closed: "text-status-failed",
};

/** GitHub PR badge: `PR 57` with state colour. */
export function PrBadge({ pr, className }: { pr: GitHubPrRef; className?: string }) {
  const Icon = prIcon[pr.state];
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center gap-1 rounded-full border border-border px-1.5 font-mono text-3xs text-muted-foreground tabular-nums",
        className,
      )}
      title={`${pr.title ?? "Pull request"} (${pr.state})`}
    >
      <Icon className={cn("size-2.5", prColor[pr.state])} />
      {pr.number}
    </span>
  );
}

/** Inline keyboard hint like `Ctrl K`. */
export function Hotkey({ keys, className }: { keys: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)}>
      {keys.split(" ").map((k) => (
        <kbd
          key={k}
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-border bg-muted/60 px-1 font-sans text-3xs font-medium text-muted-foreground"
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}
