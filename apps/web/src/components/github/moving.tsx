import type { GithubMove } from "@codeden/contracts";
import { ArrowUpRight } from "lucide-react";

const items = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A project whose own issues move to the GitHub repository it got (§9, Local projects). */
export function MovingToGithub({ move }: { move: GithubMove }) {
  const { repository, inProgress, openItems, blockedBy } = move;
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-lg bg-primary/[0.07] px-3.5 py-2.5 text-[13px]"
      data-testid="moving-to-github"
    >
      <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">Moving to {repository}</p>
        <p className="text-muted-foreground">
          {inProgress > 0
            ? `${items(inProgress, "piece")} of work in progress finish${inProgress === 1 ? "es" : ""} here first; nothing new starts until then.`
            : "Nothing new starts until the move is done."}
          {openItems > 0 &&
            ` ${items(openItems, "open issue")} go${openItems === 1 ? "es" : ""} along.`}
        </p>
        {blockedBy && <p>{blockedBy}.</p>}
      </div>
    </div>
  );
}
