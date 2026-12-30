import {
  type CreateGithubIssueRequest,
  type GithubIssue,
  type GithubIssueDetails,
  type GithubLabelRequest,
  LOCAL_WORK_AUTHOR,
  type LocalComment,
  localWorkUrl,
  type NewEvent,
  type SetIssueStateRequest,
  type TriageIssueRequest,
  type TriageIssueResult,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { notFound } from "../errors";
import { diffIssue } from "../github/diff";
import {
  BODY_LIMIT,
  CODEDEN_COMMENT_MARKER,
  isCodedenComment,
  withoutMarker,
} from "../github/issues";
import type { GithubStore } from "../github/store";
import type { LocalWorkStore } from "./store";

/** Who a comment is from: the person, or CodeDen and its agents. */
export type CommentBy = "user" | "codeden";

export interface ItemDeps {
  /** The issue and pull request rows, shared with GitHub projects. */
  rows: GithubStore;
  store: LocalWorkStore;
  events: EventStore;
}

/**
 * The work items of a project without GitHub (§9, Local projects). They are ordinary issues to the
 * rest of CodeDen: the same rows, the same `issue.*` events.
 */
export class LocalItems {
  constructor(private readonly deps: ItemDeps) {}

  get(projectId: string, number: number): GithubIssue {
    const issue = this.deps.rows.issue(projectId, number);
    if (!issue) throw notFound(`There is no issue #${number}`, "issue_not_found");
    return issue;
  }

  details(projectId: string, number: number): GithubIssueDetails {
    const url = localWorkUrl(projectId, number);
    const recentComments = this.deps.store
      .comments(projectId, number)
      .slice(-20)
      .map(({ id, author, body, createdAt }) => ({
        id,
        author,
        body: withoutMarker(body),
        createdAt,
        url,
      }));
    return { ...this.get(projectId, number), recentComments };
  }

  create(projectId: string, req: CreateGithubIssueRequest): GithubIssue {
    const number = this.deps.store.nextNumber(projectId);
    const now = new Date().toISOString();
    const issue: GithubIssue = {
      projectId,
      number,
      title: req.title,
      state: "open",
      url: localWorkUrl(projectId, number),
      labels: [...new Set(req.labels)],
      author: LOCAL_WORK_AUTHOR,
      body: req.body,
      comments: 0,
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      stateReason: null,
      sessionIds: [],
    };
    this.deps.events.append([{ type: "issue.opened", sessionId: null, payload: { issue } }]);
    return issue;
  }

  label(projectId: string, number: number, req: GithubLabelRequest): GithubIssue {
    const issue = this.get(projectId, number);
    const kept = issue.labels.filter((l) => !req.remove.includes(l));
    return this.save(issue, { labels: [...new Set([...kept, ...req.add])] });
  }

  setState(projectId: string, number: number, req: SetIssueStateRequest): GithubIssue {
    const issue = this.get(projectId, number);
    if (issue.state === req.state) return issue;
    return this.save(
      issue,
      req.state === "open"
        ? { state: "open", closedAt: null, stateReason: null }
        : {
            state: "closed",
            closedAt: new Date().toISOString(),
            stateReason: req.reason ?? "completed",
          },
    );
  }

  triage(projectId: string, number: number, req: TriageIssueRequest): TriageIssueResult {
    this.label(projectId, number, { add: req.labels, remove: req.removeLabels });
    const comment = req.comment ? this.comment(projectId, number, req.comment, "codeden") : null;
    if (req.close) {
      const reason = req.decision === "ready" ? "completed" : "not_planned";
      this.setState(projectId, number, { state: "closed", reason });
    }
    const issue = this.get(projectId, number);
    return {
      issue,
      decision: req.decision,
      commentUrl: comment?.url ?? null,
      closed: issue.state === "closed",
    };
  }

  /** Comment on a work item or a change; both share one numbering. */
  comment(
    projectId: string,
    number: number,
    text: string,
    by: CommentBy,
  ): { id: number; url: string } {
    const { rows, store, events } = this.deps;
    const issue = rows.issue(projectId, number);
    if (!issue && !rows.pr(projectId, number)) {
      throw notFound(`There is no issue or pull request #${number}`, "issue_not_found");
    }
    const isMarked = by === "user" || isCodedenComment(text);
    const createdAt = new Date().toISOString();
    const comment: LocalComment = {
      id: store.nextCommentId(projectId),
      projectId,
      number,
      author: LOCAL_WORK_AUTHOR,
      body: isMarked ? text : `${text}\n\n${CODEDEN_COMMENT_MARKER}`,
      createdAt,
    };
    const added: NewEvent[] = [
      { type: "local.comment.added", sessionId: null, payload: { comment } },
    ];
    const url = localWorkUrl(projectId, number);
    if (issue) {
      const { id, author, body } = comment;
      const shown = withoutMarker(body).slice(0, BODY_LIMIT);
      const fromCodeden = isCodedenComment(body);
      added.push({
        type: "issue.commented",
        sessionId: null,
        payload: {
          issue: { ...issue, comments: issue.comments + 1, updatedAt: createdAt },
          comments: [{ id, author, body: shown, createdAt, url, fromCodeden }],
        },
      });
    }
    events.append(added);
    return { id: comment.id, url };
  }

  private save(issue: GithubIssue, change: Partial<GithubIssue>): GithubIssue {
    const next = { ...issue, ...change, updatedAt: new Date().toISOString() };
    const events = diffIssue(issue, next);
    if (events.length === 0) return issue;
    this.deps.events.append(events);
    return next;
  }
}
