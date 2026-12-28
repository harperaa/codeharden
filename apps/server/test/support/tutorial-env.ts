import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  FactoryItem,
  FactoryPreview,
  Tutorial,
  TutorialAnswer,
  TutorialStep,
} from "@codeden/contracts";
import { expect, vi } from "vitest";
import { type RunningServer, startServer } from "../../src";
import { type Exec, runTool } from "../../src/services/exec";
import { removeTree } from "./remove-tree";

/**
 * A server with the factory tutorial (§13) for its tests: real git in a temporary folder, GitHub
 * as a scripted `gh` and API, and what the agents and the app would do written by the test.
 */
const TOKEN = "e".repeat(64);
const GH_TOKEN = "gho_notARealTokenButItLooksLikeOne01";

const STARTED = new Date().toISOString();

const IDLE: FactoryPreview = {
  phase: "idle",
  branch: "main",
  sha: null,
  syncedAt: null,
  localNote: null,
  note: null,
  plan: null,
  url: null,
  error: null,
  output: "",
};

export class TutorialEnv {
  readonly home = mkdtempSync(join(tmpdir(), "codeden-tutorial-"));
  readonly repositories = new Map<string, { private: boolean }>();
  readonly issues: Array<{ number: number; title: string; body: string; labels: string[] }> = [];
  /** Every program that was run, by its first words. */
  readonly ran: string[] = [];
  /** What the app is doing. */
  app: FactoryPreview = IDLE;
  signedIn = true;
  pushFails = false;
  /** GitHub does the next thing it is asked to create, and its answer never arrives. */
  losesReply = false;
  /** Runs before a program does, to hold it up. */
  before: (command: string) => Promise<void> = async () => {};
  server!: RunningServer;

  static async start(): Promise<TutorialEnv> {
    const env = new TutorialEnv();
    writeFileSync(join(env.home, "gitconfig"), "[user]\n\tname = Ada\n\temail = ada@example.com\n");
    await env.start();
    // CodeHarden: the app preview is off until a person turns it on, and the tutorial needs it.
    env.server.services.settings.update({ harden: { factoryAppPreview: true } });
    return env;
  }

  /** Starts the server, also again after `server.close()`. */
  async start(): Promise<void> {
    this.server = await startServer({
      port: 0,
      dataDir: join(this.home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      userHome: this.home,
      projectsDir: join(this.home, "projects"),
      exec: this.exec,
      github: { fetch: this.github, baseUrl: "https://api.github.test", sync: false },
      factory: { autoTick: false },
    });
    const { factory, setup, previews } = this.server.services;
    const agent = { id: "fake", name: "Fake", checked: true, runnable: true };
    const fine = { reason: null, until: null, detail: null, fix: null, message: null };
    vi.spyOn(factory, "providerChoices").mockResolvedValue([{ ...agent, ...fine }]);
    vi.spyOn(setup, "status").mockRejectedValue(new Error("not looked at"));
    vi.spyOn(previews, "status").mockImplementation(() => this.app);
    vi.spyOn(previews, "act").mockImplementation(async () => this.app);
  }

  async restart(): Promise<void> {
    await this.server.close();
    await this.start();
  }

  async end(): Promise<void> {
    await this.server.close();
    await removeTree(this.home);
  }

  folder = (name = "little-list") => join(this.home, "projects", name);
  bare = (name: string) => join(this.home, "github", `${name}.git`);
  git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();

  private exec: Exec = async (command, args, opts) => {
    this.ran.push([command, args[0]].join(" "));
    await this.before(command);
    const says = (stdout: string, code = 0) => ({
      code,
      stdout,
      stderr: "",
      notFound: false,
      timedOut: false,
      path: command,
    });
    if (command === "gh")
      return args[0] === "auth" ? says(GH_TOKEN, this.signedIn ? 0 : 1) : says("https");
    if (command === "node") return says("v24.5.0");
    if (command !== "git") return { ...says("", 1), notFound: true };
    const pushing = args.includes("push");
    if (pushing && this.pushFails) return { ...says("", 1), stderr: "remote: no route to host" };
    const local = `url.file:///${join(this.home, "github").replaceAll("\\", "/")}/.insteadOf=https://github.com/`;
    return runTool("git", pushing ? ["-c", local, ...args] : args, {
      ...opts,
      env: {
        ...opts?.env,
        GIT_CONFIG_GLOBAL: join(this.home, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  };

  private github: typeof fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const answer = (status: number, body: unknown) => {
      if (init?.method === "POST" && this.losesReply) {
        this.losesReply = false;
        throw new TypeError("fetch failed");
      }
      return Response.json(body, { status });
    };
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const repository = (name: string) => ({
      full_name: name,
      html_url: `https://github.com/${name}`,
      ...this.repositories.get(name),
    });
    if (pathname === "/user") return answer(200, { login: "octo" });
    if (pathname === "/user/repos") {
      const name = `octo/${body.name}`;
      this.repositories.set(name, { private: body.private });
      execFileSync("git", ["init", "--quiet", "--bare", this.bare(name)]);
      return answer(201, repository(name));
    }
    const about = (issue: (typeof this.issues)[number]) => ({
      ...issue,
      state: "open",
      labels: issue.labels.map((name) => ({ name })),
      html_url: `https://github.com/octo/little-list/issues/${issue.number}`,
      user: { login: "octo" },
      created_at: STARTED,
      updated_at: STARTED,
      closed_at: null,
      comments: 0,
    });
    if (pathname.endsWith("/issues") && init?.method === "POST") {
      const issue = { number: this.issues.length + 1, ...body };
      this.issues.push(issue);
      return answer(201, about(issue));
    }
    if (pathname.endsWith("/issues")) return answer(200, this.issues.map(about).reverse());
    const one = /\/issues\/(\d+)(\/comments)?$/.exec(pathname);
    const known = this.issues.find((i) => i.number === Number(one?.[1]));
    if (known) return answer(200, one?.[2] ? [] : about(known));
    const compare = /^\/repos\/(.+)\/compare\/(\w+)\.\.\.(.+)$/.exec(pathname);
    if (compare) {
      const [, at = "", commit = "", branch = ""] = compare;
      try {
        const ahead = this.git(this.bare(at), "rev-list", "--count", `${commit}..${branch}`);
        this.git(this.bare(at), "merge-base", "--is-ancestor", commit, branch);
        return answer(200, { status: Number(ahead) > 0 ? "ahead" : "identical", files: [] });
      } catch {
        return answer(404, { message: "Not Found" });
      }
    }
    const branch = /^\/repos\/(.+)\/branches\/(\w+)$/.exec(pathname);
    if (branch) {
      const [, at = "", name = ""] = branch;
      const sha =
        existsSync(this.bare(at)) && this.git(this.bare(at), "for-each-ref", `refs/heads/${name}`);
      return sha ? answer(200, { name, commit: { sha } }) : answer(404, { message: "no" });
    }
    const all = /^\/repos\/(.+)\/branches$/.exec(pathname)?.[1];
    if (all && this.repositories.has(all)) {
      const shown = "--format=%(refname:short) %(objectname)";
      const refs = this.git(this.bare(all), "for-each-ref", shown);
      const branches = refs.split("\n").filter(Boolean);
      return answer(
        200,
        branches.map((ref) => ({ name: ref.split(" ")[0], commit: { sha: ref.split(" ")[1] } })),
      );
    }
    const name = pathname.replace("/repos/", "");
    return this.repositories.has(name)
      ? answer(200, repository(name))
      : answer(404, { message: "no" });
  };

  /** A request of the page's. */
  async request(path: string, body?: object, token = TOKEN) {
    const res = await fetch(`${this.server.url}/api${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as { tutorial: Tutorial } };
  }

  open = async () => (await this.request("/tutorial/open", {})).body.tutorial;
  look = async () => (await this.server.services.tutorial.look()) as Tutorial;
  now = () => this.server.services.tutorial.current() as Tutorial;
  reply = (answer: TutorialAnswer, step: TutorialStep = this.now().step) =>
    this.request("/tutorial/answer", { tutorialId: this.now().id, step, answer });

  /** An answer that is taken. */
  say = async (answer: TutorialAnswer): Promise<Tutorial> => {
    const { status, body } = await this.reply(answer);
    expect(status).toBe(200);
    return body.tutorial;
  };

  /** Up to the question about the repository. */
  async untilRepository(): Promise<Tutorial> {
    await this.open();
    await this.say({ do: "agree" });
    return this.say({ do: "keep_vision" });
  }

  /** Up to the running app, ready for a request. Returns the project's id. */
  async untilAsk(): Promise<string> {
    const { proposal } = await this.untilRepository();
    if (!proposal) throw new Error("no proposal");
    await this.say({ do: "create_repository", proposal });
    this.runApp();
    expect((await this.look()).step).toBe("ask");
    return this.now().projectId ?? "";
  }

  /** The app runs, or doesn't any more. */
  runApp(runs = true): void {
    this.app = runs
      ? { ...IDLE, phase: "running", url: "http://127.0.0.1:4777/", sha: "first" }
      : IDLE;
  }

  /** The factory takes the filed issue on. */
  takenOn(projectId: string): (patch: Partial<FactoryItem>) => void {
    const { data } = this.server.services.factory;
    const issue = { number: 1, url: "https://github.com/octo/little-list/issues/1", title: "x" };
    const { id } = data.createItem({
      projectId,
      workKey: "issue:1",
      title: "Make it green",
      summary: "",
      source: "issue",
      stage: "backlog",
      type: "feature",
      issue,
    });
    // The server may have been started again since.
    return (patch) => this.server.services.factory.data.updateItem(id, (i) => ({ ...i, ...patch }));
  }
}

export const kinds = (t: Tutorial) => t.moments.map((m) => m.kind);
