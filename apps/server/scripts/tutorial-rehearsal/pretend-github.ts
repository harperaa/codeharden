import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeGithub } from "../../test/support/fake-github";

/**
 * A GitHub for rehearsing the tutorial without the network: the API of the tests' fake one, over
 * one real bare repository on disk, so what is pushed, reviewed and merged is real git.
 */
export class PretendGithub extends FakeGithub {
  /** `octo/little-list`, once it was created. */
  repository: string | null = null;
  private isPrivate = true;

  /** `slowPushS`: how long a push hangs before its commits are taken, to cut it off meanwhile. */
  constructor(
    private readonly root: string,
    private readonly slowPushS = 0,
  ) {
    super();
    // Going on with an earlier rehearsal: the repository it had made.
    const octo = join(root, "octo");
    const made = existsSync(octo) && readdirSync(octo).find((name) => name.endsWith(".git"));
    if (made) this.repository = `octo/${made.replace(/\.git$/, "")}`;
  }

  /** Where `https://github.com/` leads in this rehearsal. */
  get rewrite(): string {
    return `file:///${this.root.replaceAll("\\", "/")}/`;
  }

  override tick(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  private git(...args: string[]): string {
    const dir = join(this.root, `${this.repository}.git`);
    const who = ["-c", "user.name=GitHub", "-c", "user.email=noreply@github.com"];
    return execFileSync("git", ["-C", dir, ...who, ...args], { encoding: "utf8" }).trim();
  }

  readonly serve: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const path = decodeURIComponent(url.pathname);
    const answer = (data: unknown, status = 200) => Response.json(data, { status });
    if (path === "/user/repos" && method === "POST") {
      this.repository = `octo/${body.name}`;
      this.isPrivate = body.private;
      const dir = join(this.root, `${this.repository}.git`);
      execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", dir]);
      const hook = join(dir, "hooks", "pre-receive");
      if (this.slowPushS)
        writeFileSync(hook, `#!/bin/sh\nsleep ${this.slowPushS}\n`, { mode: 0o755 });
      return answer(this.meta(), 201);
    }
    if (path === "/user" || path === "/graphql") {
      this.follow();
      return this.named(await this.fetch(url, init));
    }
    const prefix = `/repos/${this.repository}`;
    if (!this.repository || !path.startsWith(prefix)) return answer({ message: "Not Found" }, 404);
    const rest = path.slice(prefix.length);
    if (rest === "") return answer(this.meta());
    if (rest === "/branches")
      return answer(this.has("main") ? [{ name: "main", commit: this.commit("main") }] : []);
    if (rest === "/branches/main")
      return this.has("main")
        ? answer({ name: "main", protected: false, commit: this.commit("main") })
        : answer({ message: "Branch not found" }, 404);
    if (/^\/commits\/[^/]+\/status$/.test(rest)) return answer({ statuses: [], state: "pending" });
    if (/^\/commits\/[^/]+\/check-runs$/.test(rest)) return answer({ check_runs: [] });
    const compare = /^\/compare\/(.+?)\.\.\.(.+)$/.exec(rest);
    if (compare) {
      const [, base = "", head = ""] = compare;
      const known = this.has(base) && this.has(head);
      return known ? answer(this.compare(base, head)) : answer({ message: "Not Found" }, 404);
    }
    const merge = /^\/pulls\/(\d+)\/merge$/.exec(rest);
    if (merge && method === "PUT")
      return answer(this.merge(Number(merge[1]), String(body.commit_title ?? "Merge")));
    this.follow();
    url.pathname = `/repos/${this.owner}/${this.repo}${rest}`;
    const res = await this.fetch(url, init);
    if (res.status === 404) console.log(`[pretend github] no answer for ${method} ${rest}`);
    this.follow();
    return this.named(res);
  };

  private meta() {
    const url = `https://github.com/${this.repository}`;
    return {
      full_name: this.repository,
      html_url: url,
      private: this.isPrivate,
      default_branch: "main",
    };
  }

  private has(ref: string): boolean {
    try {
      this.git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
      return true;
    } catch {
      return false;
    }
  }

  private commit(ref: string) {
    const sha = this.git("rev-parse", ref);
    return { sha, commit: { tree: { sha: this.git("rev-parse", `${ref}^{tree}`) } } };
  }

  private compare(base: string, head: string) {
    const count = (range: string) => Number(this.git("rev-list", "--count", range));
    const names = this.git("diff", "--name-only", `${base}...${head}`).split("\n").filter(Boolean);
    const [ahead, behind] = [count(`${base}..${head}`), count(`${head}..${base}`)];
    return {
      status: ahead ? (behind ? "diverged" : "ahead") : behind ? "behind" : "identical",
      ahead_by: ahead,
      behind_by: behind,
      files: names.map((filename) => ({
        filename,
        status: "modified",
        sha: this.git("rev-parse", `${head}:${filename}`),
        patch: this.git("diff", `${base}...${head}`, "--", filename),
      })),
    };
  }

  /** Open pull requests have the head and the files their branch has now. */
  private follow(): void {
    for (const issue of this.issues.values()) {
      const { pr } = issue;
      if (!pr || pr.merged) continue;
      try {
        pr.headSha = this.git("rev-parse", `refs/heads/${pr.head}`);
        pr.files = this.git("diff", "--numstat", `main...refs/heads/${pr.head}`)
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [additions, deletions, filename = ""] = line.split("\t");
            const counts = { additions: Number(additions), deletions: Number(deletions) };
            return { filename, status: "modified", ...counts };
          });
      } catch {
        // Its branch isn't there: it keeps what it had.
      }
    }
  }

  /** A squash merge, as the factory asks for. */
  private merge(number: number, title: string) {
    const issue = this.issues.get(number);
    if (!issue?.pr) throw new Error(`There is no pull request #${number}`);
    const tree = this.git("merge-tree", "--write-tree", "main", `refs/heads/${issue.pr.head}`);
    const sha = this.git("commit-tree", tree.split("\n")[0] ?? "", "-p", "main", "-m", title);
    this.git("update-ref", "refs/heads/main", sha);
    this.touch(number, (i) => {
      if (!i.pr) return;
      Object.assign(i.pr, { merged: true, mergedAt: this.tick() });
      Object.assign(i, { state: "closed", closedAt: this.tick() });
    });
    const fixes = /fixes #(\d+)/i.exec(issue.body)?.[1];
    if (fixes)
      this.touch(Number(fixes), (i) =>
        Object.assign(i, { state: "closed", closedAt: this.tick() }),
      );
    return { merged: true, sha };
  }

  /** The fake one's answers, by the name this repository has. */
  private async named(res: Response): Promise<Response> {
    if (res.status === 304) return res;
    const text = (await res.text()).replaceAll(`${this.owner}/${this.repo}`, `${this.repository}`);
    return new Response(text, { status: res.status, headers: res.headers });
  }
}
