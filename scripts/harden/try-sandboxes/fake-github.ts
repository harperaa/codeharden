/**
 * A scripted GitHub for the trial, plugged into the server's GitHub client as its `fetch` (the
 * server's own transport option): nothing goes to github.com and no real sign-in is read. It
 * serves one repository, `acme/widgets`, whose refs and commits are the local bare repository's:
 * the repository and its default branch, the branch's protection (protected, a pull request
 * required), its rules and rulesets, every ref (`git/matching-refs`), pull requests (made, listed,
 * read, merged: a merge is only recorded, the bare repository's `main` doesn't move), issues and
 * their comments, and the GraphQL the app asks for pull requests and the signed-in account. Any
 * other route answers 404. Ported in spirit from the server tests' fake GitHub; nothing here is
 * imported from a test folder.
 */
import { execFile } from "node:child_process";

export const TRIAL_OWNER = "acme";
export const TRIAL_REPO = "widgets";
/** The fake token in the trial's in-memory keychain (`github.token`); it opens nothing real. */
export const TRIAL_GITHUB_TOKEN = "trial-github-token-not-a-real-credential";
const LOGIN = "trial-user";

interface Pull {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
  state: "open" | "closed";
  merged: boolean;
  mergedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  comments: { id: number; body: string; createdAt: string }[];
  createdAt: string;
  updatedAt: string;
}

type Answer = { status: number; data: unknown; headers?: Record<string, string> };
const ok = (data: unknown, status = 200): Answer => ({ status, data });
const NOT_FOUND: Answer = { status: 404, data: { message: "Not Found" } };

export class TrialGithub {
  private readonly pulls = new Map<number, Pull>();
  private readonly issues = new Map<number, Issue>();
  private next = 1;
  private nextComment = 1000;

  constructor(private readonly bare: string) {}

  private git(...args: string[]): Promise<string> {
    return new Promise((resolve) => {
      execFile("git", ["-C", this.bare, ...args], { encoding: "utf8" }, (error, stdout) =>
        resolve(error ? "" : stdout),
      );
    });
  }

  /** Every ref of the bare repository, as `git/matching-refs` lists them. */
  private async refs(): Promise<{ ref: string; sha: string }[]> {
    const out = await this.git("for-each-ref", "--format=%(refname) %(objectname)");
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [ref = "", sha = ""] = line.split(" ");
        return { ref, sha };
      });
  }

  private async sha(branch: string): Promise<string | null> {
    return (await this.refs()).find((r) => r.ref === `refs/heads/${branch}`)?.sha ?? null;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const token = (headers.get("authorization") ?? "").replace(/^(token|bearer)\s+/i, "");
    const raw = typeof init?.body === "string" ? init.body : null;
    let answer: Answer;
    if (token !== TRIAL_GITHUB_TOKEN)
      answer = { status: 401, data: { message: "Bad credentials" } };
    else {
      try {
        const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
        answer = await this.route(method, decodeURIComponent(url.pathname), url.searchParams, body);
      } catch (error) {
        answer = { status: 500, data: { message: String(error) } };
      }
    }
    return new Response(answer.status === 204 ? null : JSON.stringify(answer.data), {
      status: answer.status,
      headers: { "content-type": "application/json; charset=utf-8", ...answer.headers },
    });
  };

  private now(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  private async route(
    method: string,
    path: string,
    query: URLSearchParams,
    b: Record<string, unknown>,
  ): Promise<Answer> {
    if (method === "GET" && path === "/user") return ok({ login: LOGIN, id: 1 });
    if (method === "POST" && path === "/graphql") return ok(await this.graphql(String(b.query)));
    const prefix = `/repos/${TRIAL_OWNER}/${TRIAL_REPO}`;
    if (path !== prefix && !path.startsWith(`${prefix}/`)) return NOT_FOUND;
    const rest = path.slice(prefix.length);
    if (rest.startsWith("/pulls")) return this.pullRoute(method, rest, query, b);
    if (rest.startsWith("/issues")) return this.issueRoute(method, rest, query, b);
    if (method !== "GET") return NOT_FOUND;
    if (rest === "") return ok(this.repository());
    const branch = rest.match(/^\/branches\/([^/]+)$/)?.[1];
    if (branch) {
      const sha = await this.sha(branch);
      if (!sha) return NOT_FOUND;
      return ok({ name: branch, protected: branch === "main", commit: { sha } });
    }
    // Classic protection's signature rule isn't readable: the app then reads the rules.
    if (/^\/branches\/[^/]+\/protection\/required_signatures$/.test(rest)) return NOT_FOUND;
    const ruled = rest.match(/^\/rules\/branches\/([^/]+)$/)?.[1];
    if (ruled) {
      return ok(ruled === "main" ? [{ type: "pull_request" }, { type: "non_fast_forward" }] : []);
    }
    if (rest === "/rulesets") return ok([]);
    const matching = rest.match(/^\/git\/matching-refs\/?(.*)$/);
    if (matching) {
      const prefixRef = matching[1] ? `refs/${matching[1]}` : "";
      const refs = (await this.refs()).filter((r) => r.ref.startsWith(prefixRef));
      return ok(refs.map((r) => ({ ref: r.ref, object: { sha: r.sha, type: "commit" } })));
    }
    if (/^\/commits\/[^/]+\/status$/.test(rest)) {
      return ok({ state: "success", statuses: [], total_count: 0 });
    }
    if (/^\/commits\/[^/]+\/check-runs$/.test(rest)) return ok({ total_count: 0, check_runs: [] });
    return NOT_FOUND;
  }

  private repository() {
    return {
      id: 1,
      name: TRIAL_REPO,
      full_name: `${TRIAL_OWNER}/${TRIAL_REPO}`,
      owner: { login: TRIAL_OWNER },
      private: true,
      default_branch: "main",
      html_url: `https://github.com/${TRIAL_OWNER}/${TRIAL_REPO}`,
      clone_url: `https://github.com/${TRIAL_OWNER}/${TRIAL_REPO}.git`,
      permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
    };
  }

  private async restPull(p: Pull) {
    const [headSha, baseSha] = await Promise.all([this.sha(p.head), this.sha(p.base)]);
    return {
      number: p.number,
      title: p.title,
      body: p.body,
      state: p.state,
      draft: p.draft,
      merged: p.merged,
      merged_at: p.mergedAt,
      mergeable: true,
      html_url: `https://github.com/${TRIAL_OWNER}/${TRIAL_REPO}/pull/${p.number}`,
      user: { login: LOGIN },
      head: { ref: p.head, sha: headSha ?? "" },
      base: { ref: p.base, sha: baseSha ?? "" },
      created_at: p.createdAt,
      updated_at: p.updatedAt,
      additions: 0,
      deletions: 0,
      changed_files: (await this.files(p)).length,
    };
  }

  /** What the branch changes against its base, from the bare repository. */
  private async files(p: Pull) {
    const out = await this.git("diff", "--numstat", `${p.base}...${p.head}`);
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [add = "0", del = "0", filename = ""] = line.split("\t");
        return {
          filename,
          status: "modified",
          additions: Number(add) || 0,
          deletions: Number(del) || 0,
        };
      });
  }

  private async pullRoute(
    method: string,
    rest: string,
    query: URLSearchParams,
    b: Record<string, unknown>,
  ): Promise<Answer> {
    if (method === "GET" && rest === "/pulls") {
      const head = (query.get("head") ?? "").split(":").pop();
      const state = query.get("state") ?? "open";
      const list = [...this.pulls.values()].filter(
        (p) => (state === "all" || p.state === state) && (!head || p.head === head),
      );
      return ok(await Promise.all(list.map((p) => this.restPull(p))));
    }
    if (method === "POST" && rest === "/pulls") {
      const at = this.now();
      const pull: Pull = {
        number: this.next++,
        title: String(b.title ?? "A change"),
        body: String(b.body ?? ""),
        head:
          String(b.head ?? "")
            .split(":")
            .pop() ?? "",
        base: String(b.base ?? "main"),
        draft: Boolean(b.draft),
        state: "open",
        merged: false,
        mergedAt: null,
        createdAt: at,
        updatedAt: at,
      };
      if (!(await this.sha(pull.head))) {
        return { status: 422, data: { message: `No branch ${pull.head} on the bare repository` } };
      }
      this.pulls.set(pull.number, pull);
      return ok(await this.restPull(pull), 201);
    }
    const m = rest.match(/^\/pulls\/(\d+)(\/[a-z_]+)?$/);
    const pull = m ? this.pulls.get(Number(m[1])) : undefined;
    if (!m || !pull) return NOT_FOUND;
    const tail = m[2] ?? "";
    if (tail === "" && method === "PATCH") {
      if (typeof b.title === "string") pull.title = b.title;
      if (typeof b.body === "string") pull.body = b.body;
      if (b.state === "closed" || b.state === "open") pull.state = b.state;
      pull.updatedAt = this.now();
    }
    if (tail === "") return ok(await this.restPull(pull));
    if (tail === "/files") return ok(await this.files(pull));
    if (tail === "/reviews" || tail === "/comments" || tail === "/requested_reviewers") {
      return ok([]);
    }
    if (tail === "/merge" && method === "PUT") {
      pull.merged = true;
      pull.state = "closed";
      pull.mergedAt = this.now();
      pull.updatedAt = pull.mergedAt;
      return ok({ merged: true, sha: (await this.sha(pull.head)) ?? "", message: "Merged" });
    }
    return NOT_FOUND;
  }

  private restIssue(i: Issue) {
    return {
      number: i.number,
      title: i.title,
      body: i.body,
      state: i.state,
      labels: i.labels.map((name) => ({ name })),
      user: { login: LOGIN },
      comments: i.comments.length,
      html_url: `https://github.com/${TRIAL_OWNER}/${TRIAL_REPO}/issues/${i.number}`,
      created_at: i.createdAt,
      updated_at: i.updatedAt,
      closed_at: null,
    };
  }

  private async issueRoute(
    method: string,
    rest: string,
    query: URLSearchParams,
    b: Record<string, unknown>,
  ): Promise<Answer> {
    if (method === "GET" && rest === "/issues") {
      const state = query.get("state") ?? "open";
      return ok(
        [...this.issues.values()]
          .filter((i) => state === "all" || i.state === state)
          .map((i) => this.restIssue(i)),
      );
    }
    if (method === "POST" && rest === "/issues") {
      const at = this.now();
      const issue: Issue = {
        number: this.next++,
        title: String(b.title ?? "An issue"),
        body: String(b.body ?? ""),
        state: "open",
        labels: Array.isArray(b.labels) ? b.labels.map(String) : [],
        comments: [],
        createdAt: at,
        updatedAt: at,
      };
      this.issues.set(issue.number, issue);
      return ok(this.restIssue(issue), 201);
    }
    const m = rest.match(/^\/issues\/(\d+)(\/[a-z]+)?(?:\/(.+))?$/);
    const n = Number(m?.[1]);
    const issue = this.issues.get(n);
    const tail = m?.[2] ?? "";
    // A pull request is an issue too: its comments and labels are kept on an issue of its own.
    if (!issue && this.pulls.has(n) && tail === "/comments") {
      return method === "GET" ? ok([]) : ok({ id: this.nextComment++, body: b.body }, 201);
    }
    if (!m || !issue) return NOT_FOUND;
    if (tail === "" && method === "PATCH") {
      if (b.state === "closed" || b.state === "open") issue.state = b.state;
      issue.updatedAt = this.now();
    }
    if (tail === "") return ok(this.restIssue(issue));
    if (tail === "/comments" && method === "GET") {
      return ok(
        issue.comments.map((c) => ({
          id: c.id,
          body: c.body,
          user: { login: LOGIN },
          created_at: c.createdAt,
        })),
      );
    }
    if (tail === "/comments" && method === "POST") {
      const comment = { id: this.nextComment++, body: String(b.body ?? ""), createdAt: this.now() };
      issue.comments.push(comment);
      return ok({ id: comment.id, body: comment.body }, 201);
    }
    if (tail === "/labels" && method === "POST") {
      for (const l of Array.isArray(b.labels) ? b.labels.map(String) : []) {
        if (!issue.labels.includes(l)) issue.labels.push(l);
      }
      return ok(issue.labels.map((name) => ({ name })));
    }
    if (tail === "/labels" && method === "DELETE" && m[3]) {
      issue.labels = issue.labels.filter((l) => l !== m[3]);
      return ok([]);
    }
    return NOT_FOUND;
  }

  private async graphql(query: string) {
    const repository: Record<string, unknown> = {};
    for (const m of query.matchAll(/pr(\d+): pullRequest\(number: (\d+)\)/g)) {
      const pull = this.pulls.get(Number(m[2]));
      repository[`pr${m[1]}`] = pull ? await this.prNode(pull) : null;
    }
    const viewer = /\bviewer\s*\{\s*login\s*\}/.test(query) ? { viewer: { login: LOGIN } } : {};
    return { data: { ...viewer, repository } };
  }

  private async prNode(p: Pull) {
    const headSha = (await this.sha(p.head)) ?? "";
    return {
      number: p.number,
      title: p.title,
      url: `https://github.com/${TRIAL_OWNER}/${TRIAL_REPO}/pull/${p.number}`,
      state: p.merged ? "MERGED" : p.state === "closed" ? "CLOSED" : "OPEN",
      isDraft: p.draft,
      merged: p.merged,
      mergedAt: p.mergedAt,
      closedAt: p.state === "closed" ? p.updatedAt : null,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      body: p.body,
      headRefName: p.head,
      baseRefName: p.base,
      headRefOid: headSha,
      mergeable: "MERGEABLE",
      reviewDecision: null,
      author: { login: LOGIN },
      closingIssuesReferences: { nodes: [] },
      commits: { nodes: [{ commit: { oid: headSha, messageHeadline: p.title } }] },
      head: { nodes: [{ commit: { statusCheckRollup: null } }] },
      reviewRequests: { nodes: [] },
      reviews: { nodes: [] },
    };
  }
}
