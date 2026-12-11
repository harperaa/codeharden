import type { Octokit } from "@octokit/rest";
import { errorMessage } from "../../services/errors";
import type { OutsideAlert, OutsideComment, OutsideRead } from "./ports";

/**
 * What outside review tools said on a pull request, read through verification's own GitHub
 * calls (`docs/codeharden-verification-design.md` §3.3, "Findings"; §5: no call site): review
 * comments with their thread's resolution (GraphQL, the only place GitHub keeps it), and the
 * code scanning alerts for the pull request's ref. A repository without code scanning has none;
 * any other refusal is named in `unread`, never taken for "no alerts".
 */

type Run = <T>(fn: (octokit: Octokit) => Promise<T>) => Promise<T>;

/** Pages of review threads read at most; a pull request with more fails visibly. */
export const MAX_THREAD_PAGES = 20;

const THREADS = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved
          comments(first: 1) {
            nodes { author { login } path line startLine commit { oid } url body }
          }
        }
      }
    }
  }
}`;

interface ThreadsData {
  repository: {
    pullRequest: {
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{
          isResolved: boolean;
          comments: {
            nodes: Array<{
              author: { login: string } | null;
              path: string | null;
              line: number | null;
              startLine: number | null;
              commit: { oid: string } | null;
              url: string;
              body: string;
            }>;
          };
        }>;
      };
    } | null;
  } | null;
}

type Thread = NonNullable<
  NonNullable<ThreadsData["repository"]>["pullRequest"]
>["reviewThreads"]["nodes"][number];

/**
 * Both sources, each on its own: review threads that keep failing (or pass the page limit) never
 * keep the alerts from being read, and the other way round. A source that failed is named in
 * `unread` with its error, its list left empty.
 */
export async function readOutside(
  run: Run,
  repo: { owner: string; repo: string },
  number: number,
): Promise<OutsideRead> {
  const [threads, alerts] = await Promise.allSettled([
    readThreads(run, repo, number),
    readAlerts(run, repo, number),
  ]);
  const unread: OutsideRead["unread"] = [];
  if (threads.status === "rejected") {
    unread.push({ source: "review_threads", error: errorMessage(threads.reason) });
  }
  if (alerts.status === "rejected") {
    unread.push({ source: "code_scanning", error: errorMessage(alerts.reason) });
  }
  const comments: OutsideComment[] = (threads.status === "fulfilled" ? threads.value : []).flatMap(
    (t) =>
      t.comments.nodes.slice(0, 1).map((c) => ({
        author: c.author?.login ?? "",
        path: c.path,
        startLine: c.startLine,
        line: c.line,
        commit: c.commit?.oid ?? null,
        url: c.url,
        text: c.body.slice(0, 500),
        resolved: t.isResolved,
      })),
  );
  return { comments, alerts: alerts.status === "fulfilled" ? alerts.value : [], unread };
}

/** Every review thread, page by page (`pageInfo`); more than `MAX_THREAD_PAGES` pages throws. */
async function readThreads(
  run: Run,
  repo: { owner: string; repo: string },
  number: number,
): Promise<Thread[]> {
  const out: Thread[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_THREAD_PAGES; page += 1) {
    const cursor: string | null = after;
    const data: ThreadsData = await run((o) =>
      o.graphql<ThreadsData>(THREADS, {
        owner: repo.owner,
        repo: repo.repo,
        number,
        after: cursor,
      }),
    );
    const threads = data.repository?.pullRequest?.reviewThreads;
    if (!threads) return out;
    out.push(...threads.nodes);
    if (!threads.pageInfo.hasNextPage) return out;
    after = threads.pageInfo.endCursor;
    if (!after) throw new Error("GitHub said there are more review threads but gave no cursor");
  }
  throw new Error(`more than ${MAX_THREAD_PAGES * 100} review threads on #${number}`);
}

/**
 * GitHub's answer when the repository has no code scanning: 404 (no analysis), or a 403 whose
 * message says code scanning (or Advanced Security) isn't enabled. Any other 403 (permissions,
 * a token without the scope, a secondary limit) is a real failure.
 */
export function codeScanningAbsent(error: unknown): boolean {
  const e = error as {
    status?: number;
    message?: string;
    response?: { data?: { message?: string } };
  };
  if (e.status === 404) return true;
  if (e.status !== 403) return false;
  const message = `${e.response?.data?.message ?? ""} ${e.message ?? ""}`;
  return /code scanning is not enabled|advanced security must be enabled/i.test(message);
}

async function readAlerts(
  run: Run,
  repo: { owner: string; repo: string },
  number: number,
): Promise<OutsideAlert[]> {
  try {
    const alerts = await run((o) =>
      o.paginate(o.rest.codeScanning.listAlertsForRepo, {
        owner: repo.owner,
        repo: repo.repo,
        ref: `refs/pull/${number}/head`,
        per_page: 100,
      }),
    );
    return alerts.map((a) => {
      const loc = a.most_recent_instance?.location;
      return {
        tool: a.tool?.name ?? "",
        ruleId: a.rule?.id ?? null,
        tags: a.rule?.tags ?? [],
        severity: a.rule?.security_severity_level ?? null,
        state: a.state === "fixed" ? "fixed" : a.state === "dismissed" ? "dismissed" : "open",
        dismissedReason: a.dismissed_reason ?? null,
        path: loc?.path ?? null,
        startLine: loc?.start_line ?? null,
        endLine: loc?.end_line ?? null,
        commit: a.most_recent_instance?.commit_sha ?? null,
        url: a.html_url,
        text: (a.most_recent_instance?.message?.text ?? a.rule?.description ?? "").slice(0, 500),
      };
    });
  } catch (error) {
    if (codeScanningAbsent(error)) return [];
    throw error;
  }
}
