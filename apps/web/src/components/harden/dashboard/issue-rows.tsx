import type { DashboardIssue } from "@codeden/contracts";
import { CircleDot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { platform } from "@/lib/platform";
import { ageLabel } from "./logic";

/**
 * A project's open GitHub issues, as the app last synced them, listed under its line when its
 * "Open issues" figure is clicked. Open goes to the issue on GitHub.
 */
export function IssueRows({
  issues,
  total,
  now,
}: {
  issues: readonly DashboardIssue[];
  /** All its open issues (the list holds the most recently updated ones). */
  total: number;
  now: number;
}) {
  if (issues.length === 0) {
    return (
      <p className="border-b border-border/60 px-10 py-2 text-xs text-muted-foreground">
        No open issues.
      </p>
    );
  }
  return (
    <ul data-testid="issue-rows">
      {issues.map((issue) => (
        <li
          key={issue.number}
          className="flex items-center gap-3 border-b border-border/60 px-3 py-2 pl-10"
        >
          <CircleDot className="size-4 shrink-0 text-status-done" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-sm">
            <span className="text-muted-foreground tabular-nums">#{issue.number}</span>{" "}
            {issue.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {ageLabel(issue.updatedAt, now)}
          </span>
          <Button size="sm" variant="outline" onClick={() => platform.openExternal(issue.url)}>
            Open
          </Button>
        </li>
      ))}
      {total > issues.length && (
        <li className="border-b border-border/60 px-10 py-1.5 text-xs text-muted-foreground">
          {total - issues.length} more on GitHub.
        </li>
      )}
    </ul>
  );
}
