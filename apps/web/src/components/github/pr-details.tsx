import type { GithubPrDetails } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ExternalLink, GitMerge, MessageSquare, Undo2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { useLocalWorkHere } from "@/components/harden/another-device";
import { Markdown } from "@/components/thread/markdown";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { ago } from "@/lib/format";
import { platform } from "@/lib/platform";
import { useSession } from "@/lib/queries";
import { cn } from "@/lib/utils";
import {
  CheckIcon,
  CheckLabel,
  ChecksBadge,
  PrStateBadge,
  ReviewDecisionBadge,
} from "./github-bits";
import { PrFiles, PrFilesToggle, useOpenFiles } from "./pr-files";

function Section({
  title,
  action,
  children,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-5 items-center gap-2">
        <h3 className="flex-1 text-2xs font-medium text-muted-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Why an open pull request can't merge right now; null when it can. */
export function mergeBlocker(pr: GithubPrDetails): string | null {
  if (pr.mergeable === "conflicting") return "Has merge conflicts";
  if (pr.checks.state === "failure") return "Checks failed";
  return pr.checks.state === "pending" ? "Checks are still running" : null;
}

/** Merge (squash) when the PR is open, not conflicting and checks did not fail. */
function MergeButton({ pr }: { pr: GithubPrDetails }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const merge = useMutation({
    mutationFn: () =>
      client.github.merge(pr.id, { method: "squash", sha: pr.headSha ?? undefined }),
    onSuccess: (r) => {
      if (r.merged) toast.success(`Merged #${pr.number}`);
      else toast.error("The pull request did not merge");
      void queryClient.invalidateQueries({ queryKey: ["github"] });
    },
    onError: (e) => toast.error("Couldn't merge", { description: e.message }),
  });
  if (pr.state !== "open") return null;
  const blocker = mergeBlocker(pr);
  return (
    <Button
      size="sm"
      onClick={() => merge.mutate()}
      disabled={blocker !== null || merge.isPending}
      title={blocker ?? "Squash and merge"}
    >
      <GitMerge /> {merge.isPending ? "Merging…" : "Squash and merge"}
    </Button>
  );
}

/** Turn down a pull request that CodeDen keeps itself; one on GitHub is closed there. */
function CloseButton({ pr }: { pr: GithubPrDetails }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const close = useMutation({
    mutationFn: () => client.github.closePr(pr.id),
    onSuccess: () => {
      toast.success(`Closed #${pr.number}`, { description: "Its branch is kept." });
      void queryClient.invalidateQueries({ queryKey: ["github"] });
    },
    onError: (e) => toast.error("Couldn't close it", { description: e.message }),
  });
  if (!pr.local || (pr.state !== "open" && pr.state !== "draft")) return null;
  return (
    <Button size="sm" variant="ghost" onClick={() => close.mutate()} disabled={close.isPending}>
      Close
    </Button>
  );
}

/** Take back the merge of a pull request that CodeDen keeps itself, with a commit of its own. */
function UndoButton({ pr }: { pr: GithubPrDetails }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const undo = useMutation({
    mutationFn: () => client.github.undo(pr.id),
    onSuccess: () => {
      toast.success(`Undid #${pr.number}`, { description: "What merged since is still there." });
      void queryClient.invalidateQueries({ queryKey: ["github"] });
    },
    onError: (e) => toast.error("Couldn't undo it", { description: e.message }),
    onSettled: () => setAsking(false),
  });
  if (!pr.local || pr.state !== "merged") return null;
  if (pr.local.undoneSha) return <span className="text-2xs text-muted-foreground">Undone</span>;
  if (!asking)
    return (
      <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
        <Undo2 /> Undo merge
      </Button>
    );
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      Take this change out of {pr.baseBranch} again?
      <Button size="sm" onClick={() => undo.mutate()} disabled={undo.isPending}>
        {undo.isPending ? "Undoing…" : "Undo merge"}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Keep it
      </Button>
    </span>
  );
}

/** The title, a link to the pull request where it is on GitHub. */
function Title({ pr }: { pr: GithubPrDetails }) {
  const text = (
    <span className="flex-1 text-[14px] font-medium group-hover:underline">
      {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
    </span>
  );
  if (pr.local) return <p className="flex items-start gap-2">{text}</p>;
  return (
    <button
      type="button"
      onClick={() => platform.openExternal(pr.url)}
      className="group flex w-full items-start gap-2 text-left"
    >
      {text}
      <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

function LinkedSession({ sessionId }: { sessionId: string }) {
  const session = useSession(sessionId);
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId }}
      className="inline-flex items-center gap-1 text-2xs link"
    >
      Session: {session?.title ?? session?.purpose ?? sessionId.slice(0, 8)}
      <ArrowUpRight className="size-3" />
    </Link>
  );
}

/** What people and tools said on GitHub. */
function Reviews({ pr }: { pr: GithubPrDetails }) {
  return (
    <Section title={`Reviews · ${pr.reviews.length}`}>
      {pr.reviews.length === 0 ? (
        <p className="text-xs text-muted-foreground">No reviews yet.</p>
      ) : (
        <div className="space-y-2">
          {pr.reviews.map((r) => (
            <div key={r.id} className="rounded-lg border border-border px-3 py-2">
              <div className="flex items-center gap-2 text-2xs">
                <MessageSquare className="size-3 text-muted-foreground" />
                <span className="font-medium">{r.author ?? "someone"}</span>
                <span
                  className={cn(
                    "text-muted-foreground",
                    r.state === "approved" && "text-status-done",
                    r.state === "changes_requested" && "text-status-failed",
                  )}
                >
                  {r.state.replace("_", " ")}
                </span>
                {r.submittedAt && (
                  <span className="ml-auto text-muted-foreground">{ago(r.submittedAt)}</span>
                )}
              </div>
              {r.body && <p className="mt-1 text-xs text-muted-foreground">{r.body}</p>}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/** A pull request as it is now, kept current. */
export function usePrDetails(prId: string) {
  const client = useClient();
  return useQuery({
    queryKey: ["github", "pr", prId],
    queryFn: () => client.github.pr(prId),
    refetchInterval: 30_000,
  });
}

/**
 * Live PR details (§9): state, checks, reviews, files changed (each with its diff), linked
 * session and merge.
 */
export function PrDetailsView({
  prId,
  showSession = true,
  isFramed = false,
}: {
  prId: string;
  showSession?: boolean;
  /** What stands around it has its title and its buttons already. */
  isFramed?: boolean;
}) {
  const files = useOpenFiles();
  const { data: pr, error, isLoading } = usePrDetails(prId);
  const elsewhere = useLocalWorkHere(pr);
  if (isLoading)
    return (
      <div className="space-y-2">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-24" />
      </div>
    );
  if (error || !pr)
    return <p className="text-xs text-status-failed">{error?.message ?? "PR not found"}</p>;

  return (
    <div className="space-y-5" data-testid="pr-details">
      <div className="space-y-2">
        {!isFramed && <Title pr={pr} />}
        <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
          <PrStateBadge state={pr.state} />
          <ChecksBadge checks={pr.checks} />
          <ReviewDecisionBadge decision={pr.reviewDecision} />
          <span className="text-diff-add">+{pr.additions}</span>
          <span className="text-diff-del">−{pr.deletions}</span>
          <code className="truncate font-mono text-3xs">
            {pr.headBranch} → {pr.baseBranch}
          </code>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isFramed && elsewhere && (
            <span className="text-2xs text-muted-foreground">{elsewhere}</span>
          )}
          {!isFramed && !elsewhere && (
            <>
              <MergeButton pr={pr} />
              <CloseButton pr={pr} />
              <UndoButton pr={pr} />
            </>
          )}
          {pr.mergeable === "conflicting" && (
            <span className="text-2xs text-status-failed">Merge conflicts</span>
          )}
          {showSession && pr.sessionId && <LinkedSession sessionId={pr.sessionId} />}
          {pr.linkedIssues.length > 0 && (
            <span className="text-2xs text-muted-foreground">
              Closes {pr.linkedIssues.map((n) => `#${n}`).join(", ")}
            </span>
          )}
        </div>
      </div>

      <Section title={`Checks · ${pr.checks.total}`}>
        {pr.checks.total === 0 ? (
          <p className="text-xs text-muted-foreground">
            {pr.local ? "This project has no checks." : "No checks on the head commit."}
          </p>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {pr.checks.checks.map((c) => (
              <button
                key={c.name}
                type="button"
                disabled={!c.url}
                onClick={() => c.url && platform.openExternal(c.url)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] enabled:hover:bg-accent/40"
              >
                <CheckIcon status={c.status} conclusion={c.conclusion} />
                <span className="flex-1 truncate font-mono text-[12px]">{c.name}</span>
                <CheckLabel status={c.status} conclusion={c.conclusion} />
              </button>
            ))}
          </div>
        )}
        {pr.local?.failures.map((f) => (
          <details key={f.command} className="rounded-lg border border-border text-xs">
            <summary className="cursor-pointer px-3 py-1.5">What {f.command} printed</summary>
            <pre className="max-h-72 overflow-auto border-t border-border px-3 py-2 font-mono text-[12px] whitespace-pre-wrap">
              {f.output.trim() || "Nothing"}
            </pre>
          </details>
        ))}
      </Section>

      {/* The factory's review of one that is kept here is on its item. */}
      {!pr.local && <Reviews pr={pr} />}

      <Section
        title={`Files changed · ${pr.changedFiles}`}
        action={<PrFilesToggle pr={pr} open={files.open} onChange={files.setOpen} />}
      >
        <PrFiles pr={pr} open={files.open} onToggle={files.toggle} />
      </Section>

      {pr.body.trim() && (
        <Section title="Description">
          <Markdown className="text-[13px]">{pr.body}</Markdown>
        </Section>
      )}
    </div>
  );
}
