import type { Octokit } from "@octokit/rest";
import type { OutsideAlert, OutsideComment, OutsideRead } from "./ports";

/**
 * What outside review tools said on a pull request, read through verification's own GitHub
 * calls (`docs/codeharden-verification-design.md` §3.3, "Findings"; §5: no call site): review
 * comments with their thread's resolution (GraphQL, the only place GitHub keeps it), and the
 * code scanning alerts for the pull request's ref. A repository without code scanning has none.
 */

type Run = <T>(fn: (octokit: Octokit) => Promise<T>) => Promise<T>;

const THREADS = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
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

export async function readOutside(
  run: Run,
  repo: { owner: string; repo: string },
  number: number,
): Promise<OutsideRead> {
  const data = await run((o) =>
    o.graphql<ThreadsData>(THREADS, { owner: repo.owner, repo: repo.repo, number }),
  );
  const comments: OutsideComment[] = (
    data.repository?.pullRequest?.reviewThreads.nodes ?? []
  ).flatMap((t) =>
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
  return { comments, alerts: await readAlerts(run, repo, number) };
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
    // No code scanning on the repository (403/404): no alerts, not a failure.
    const status = (error as { status?: number }).status;
    if (status === 403 || status === 404) return [];
    throw error;
  }
}
