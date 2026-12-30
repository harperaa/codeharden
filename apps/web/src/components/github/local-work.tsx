import { type GithubIssue, githubPrId, type Project } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { SectionHeading } from "@/components/common/bits";
import { Segmented } from "@/components/common/segmented";
import { Markdown } from "@/components/thread/markdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import type { GithubState } from "@/lib/api/feature-apis";
import { useFactoryStatus } from "@/lib/factory";
import { ago } from "@/lib/format";
import { LabelChip } from "./github-bits";
import { MovingToGithub } from "./moving";
import { PrDetailsView } from "./pr-details";
import { IssueRow, ListBox, PrRow } from "./project-github";
import { CheckRemoteButton } from "./remote-check";

/** File an issue in a project that keeps its own (§9, Local projects). The factory takes it on. */
export function NewIssueButton({
  projectId,
  size = "sm",
}: {
  projectId: string;
  size?: "xs" | "sm";
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const create = useMutation({
    mutationFn: () => client.github.createIssue(projectId, { title: title.trim(), body }),
    onSuccess: (issue) => {
      toast.success(`Filed #${issue.number}`, { description: "The factory takes it from here." });
      void queryClient.invalidateQueries({ queryKey: ["github"] });
      setOpen(false);
      setTitle("");
      setBody("");
    },
    onError: (e) => toast.error("Couldn't file it", { description: e.message }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (title.trim() && !create.isPending) create.mutate();
  };
  return (
    <>
      <Button size={size} variant="outline" onClick={() => setOpen(true)} data-testid="new-issue">
        <Plus /> New issue
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>New issue</DialogTitle>
              <DialogDescription>
                Say what you want, or what is wrong. An agent turns it into a finished change.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor="issue-title">Title</Label>
              <Input
                id="issue-title"
                value={title}
                maxLength={256}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="issue-body">Details</Label>
              <Textarea
                id="issue-body"
                value={body}
                rows={6}
                placeholder="Optional. What it should do, and how you would know it works."
                onChange={(e) => setBody(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!title.trim() || create.isPending}>
                {create.isPending ? "Filing…" : "File issue"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function IssueDetails({ projectId, number }: { projectId: string; number: number }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const { data: issue, error } = useQuery({
    queryKey: ["github", "issue", projectId, number],
    queryFn: () => client.github.issue(projectId, number),
  });
  const done = () => void queryClient.invalidateQueries({ queryKey: ["github"] });
  const comment = useMutation({
    mutationFn: () => client.github.comment(projectId, number, text.trim()),
    onSuccess: () => {
      setText("");
      done();
    },
    onError: (e) => toast.error("Couldn't comment", { description: e.message }),
  });
  const setState = useMutation({
    mutationFn: (state: GithubIssue["state"]) =>
      client.github.setIssueState(projectId, number, {
        state,
        ...(state === "closed" ? { reason: "not_planned" as const } : {}),
      }),
    onSuccess: done,
    onError: (e) => toast.error("Couldn't change the issue", { description: e.message }),
  });
  if (error) return <p className="text-xs text-status-failed">{error.message}</p>;
  if (!issue) return <Skeleton className="h-24" />;
  const isOpen = issue.state === "open";
  return (
    <div className="space-y-5" data-testid="local-issue">
      <div className="space-y-2">
        <p className="text-[14px] font-medium">{issue.title}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          <span>{isOpen ? "Open" : "Closed"}</span>
          <span>· updated {ago(issue.updatedAt)}</span>
          {issue.labels.map((l) => (
            <LabelChip key={l} name={l} />
          ))}
        </div>
      </div>
      {issue.body?.trim() && <Markdown className="text-[13px]">{issue.body}</Markdown>}
      {issue.recentComments.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {issue.recentComments.map((c) => (
            <li key={c.id} className="space-y-1 py-3">
              <p className="text-3xs text-muted-foreground">{ago(c.createdAt)}</p>
              <Markdown className="text-[13px]">{c.body}</Markdown>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2">
        <Textarea
          value={text}
          rows={3}
          aria-label="Comment"
          placeholder="Add a comment"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={setState.isPending}
            onClick={() => setState.mutate(isOpen ? "closed" : "open")}
          >
            {isOpen ? "Close issue" : "Reopen issue"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!text.trim() || comment.isPending}
            onClick={() => comment.mutate()}
          >
            Comment
          </Button>
        </div>
      </div>
    </div>
  );
}

const STATES: { id: GithubState; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];

/**
 * The Work tab of a factory without a GitHub repository (§9, Local projects): the issues and pull
 * requests CodeDen keeps for it, on this computer.
 */
export function LocalWork({ project, openNumber }: { project: Project; openNumber?: number }) {
  const client = useClient();
  const navigate = useNavigate();
  const [state, setState] = useState<GithubState>("open");
  const { data: factory } = useFactoryStatus(project.id);
  const prs = useQuery({
    queryKey: ["github", "prs", project.id, state],
    queryFn: () => client.github.prs(project.id, state),
  });
  const issues = useQuery({
    queryKey: ["github", "issues", project.id, state],
    queryFn: () => client.github.issues(project.id, state),
  });
  // Whether the open number is a pull request: they share one numbering with the issues.
  const all = useQuery({
    queryKey: ["github", "prs", project.id, "all"],
    queryFn: () => client.github.prs(project.id, "all"),
    enabled: openNumber !== undefined,
  });
  const isPr = all.data?.prs.some((p) => p.number === openNumber);
  const show = (work?: number) =>
    void navigate({
      to: "/projects/$projectId",
      params: { projectId: project.id },
      search: { tab: "github", ...(work ? { work } : {}) },
    });
  const checks = factory?.localChecks ?? [];
  return (
    <div className="space-y-6" data-testid="local-work">
      {factory?.moving && <MovingToGithub move={factory.moving} />}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Show" segments={STATES} value={state} onChange={setState} />
        <span className="ml-auto" />
        <NewIssueButton projectId={project.id} />
      </div>
      <section>
        <SectionHeading count={prs.data?.prs.length ?? 0}>Pull requests</SectionHeading>
        {prs.isLoading ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : (
          <ListBox empty="No pull requests.">
            {(prs.data?.prs ?? []).map((pr) => (
              <PrRow key={pr.id} pr={pr} onOpen={() => show(pr.number)} />
            ))}
          </ListBox>
        )}
      </section>
      <section>
        <SectionHeading count={issues.data?.issues.length ?? 0}>Issues</SectionHeading>
        {issues.isLoading ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : (
          <ListBox empty="No issues. File one, and the factory takes it on.">
            {(issues.data?.issues ?? []).map((issue) => (
              <IssueRow key={issue.number} issue={issue} />
            ))}
          </ListBox>
        )}
      </section>
      {!factory?.moving && (
        <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
          <p>
            {checks.length > 0
              ? `Every pull request is checked here with ${checks.join(", ")} before it merges.`
              : "This project has no checks yet, so pull requests merge on their review alone. Ask the project manager to add some."}
          </p>
          <p>
            All of this is kept on this computer. Give the project a GitHub repository whenever you
            like, and its open issues move there.
          </p>
          <CheckRemoteButton
            projectId={project.id}
            layout="inline"
            label="Look for a GitHub remote"
          />
        </div>
      )}
      <Dialog open={openNumber !== undefined} onOpenChange={(o) => !o && show()}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {isPr ? "Pull request" : "Issue"} #{openNumber}
            </DialogTitle>
          </DialogHeader>
          {openNumber !== undefined &&
            (all.isLoading ? (
              <Skeleton className="h-24" />
            ) : isPr ? (
              <PrDetailsView prId={githubPrId(project.id, openNumber)} />
            ) : (
              <IssueDetails projectId={project.id} number={openNumber} />
            ))}
        </DialogContent>
      </Dialog>
    </div>
  );
}
