import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type InboxItem, type Role, type Session } from "@codeden/contracts";
import { expect } from "vitest";
import { type RunningServer, startServer } from "../../src";
import { HARDEN_SAVE_VISION } from "../../src/harden/vision-ask";
import { type Exec, type ExecResult, runTool } from "../../src/services/exec";
import { sampleSession } from "../helpers";
import { waitUntil } from "./harness";
import { removeTree } from "./remove-tree";

const TOKEN = "e".repeat(64);
/** The login `gh` hands out; no tool may ever say it. */
export const GH_TOKEN = "gho_notARealTokenButItLooksLikeOne01";
export const VISION =
  "# Vision\n\n## Goals\n- Add and tick off tasks\n\n## Protected areas\n- payments\n";

/** Git as the person runs it, with a name of its own. */
export const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=Ada", "-c", "user.email=a@b.c", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();

/**
 * Setting a factory up through the orchestrator's tools (§10.1), over a real server without a
 * runner. Real git in temporary folders; GitHub is a scripted `gh` and API (the login is `octo`),
 * and pushes go to bare repositories on disk. The orchestrator's turn is the user's own unless a
 * test says otherwise (`turnBy`).
 */
export class SetupEnv {
  /** Repositories GitHub has, by `owner/name`; without an id, one CodeDen didn't make. */
  readonly repositories = new Map<string, { private: boolean; id?: number }>();
  private lastId = 100;
  /** Every command line CodeDen ran. */
  readonly commands: string[] = [];
  pushFails = false;
  /** Answers a command instead of running it, such as a git that takes too long. */
  intercept?: (command: string, args: string[]) => Promise<ExecResult> | ExecResult | undefined;
  /** Whether `gh` is signed in. */
  signedIn = true;

  private constructor(
    readonly home: string,
    private running?: RunningServer,
  ) {}

  static async start(): Promise<SetupEnv> {
    const home = mkdtempSync(join(tmpdir(), "codeden-setup-"));
    writeFileSync(join(home, "gitconfig"), "[user]\n\tname = Ada\n\temail = ada@example.com\n");
    const env = new SetupEnv(home);
    await env.serve();
    const session: Session = { ...sampleSession, id: "orc", role: "orchestrator" };
    env.services.sessionRepo.create(session, {
      workspaceMode: "repo_root",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    });
    env.services.store.append([
      agentEventToNewEvent("orc", { type: "thread.started", thread: { id: "t1" } }),
      agentEventToNewEvent("orc", { type: "turn.started", threadId: "t1", turnId: "u1" }),
    ]);
    env.turnBy("user");
    return env;
  }

  private async serve(): Promise<void> {
    this.running = await startServer({
      port: 0,
      dataDir: join(this.home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      userHome: this.home,
      projectsDir: join(this.home, "projects"),
      exec: this.exec,
      github: { fetch: this.api, baseUrl: "https://api.github.test", sync: false },
      factory: { autoTick: false },
    });
  }

  /** The server ends and starts again over the same data; what it only remembered is gone. */
  async restart(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    await this.running?.close();
    await this.serve();
    this.turnBy("user");
  }

  async close(): Promise<void> {
    // The server looks at a new card right after it is raised; a test may end on one.
    await new Promise((resolve) => setImmediate(resolve));
    await this.running?.close();
    await removeTree(this.home);
  }

  get server(): RunningServer {
    if (!this.running) throw new Error("not started");
    return this.running;
  }
  get services() {
    return this.server.services;
  }

  /** The repository a push to `owner/name` lands in. */
  bare(name: string): string {
    return join(this.home, "github", `${name}.git`);
  }

  private readonly exec: Exec = async (command, args, opts) => {
    this.commands.push([command, ...args].join(" "));
    const says = (stdout: string, code = 0) => ({
      code,
      stdout,
      stderr: "",
      notFound: false,
      timedOut: false,
      path: command,
    });
    const instead = await this.intercept?.(command, args);
    if (instead) return instead;
    if (command === "gh") {
      if (args[0] !== "auth") return says("https");
      return this.signedIn ? says(GH_TOKEN) : says("", 1);
    }
    if (command !== "git") return { ...says("", 1), notFound: true };
    const pushing = args.includes("push");
    if (pushing && this.pushFails) return { ...says("", 1), stderr: "remote: no route to host" };
    const disk = join(this.home, "github").replaceAll("\\", "/");
    const local = `url.file:///${disk}/.insteadOf=https://github.com/`;
    return runTool("git", pushing ? ["-c", local, ...args] : args, {
      ...opts,
      env: {
        GIT_CONFIG_GLOBAL: join(this.home, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
        ...opts?.env,
      },
    });
  };

  private readonly api: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const answer = (status: number, body: unknown) => Response.json(body, { status });
    const repository = (name: string) => ({
      full_name: name,
      html_url: `https://github.com/${name}`,
      created_at: "2020-01-01T00:00:00Z",
      id: 1,
      ...this.repositories.get(name),
    });
    if (url.pathname === "/user") return answer(200, { login: "octo" });
    if (url.pathname === "/user/repos" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string; private: boolean };
      const name = `octo/${body.name}`;
      this.lastId += 1;
      this.repositories.set(name, { private: body.private, id: this.lastId });
      execFileSync("git", ["init", "--quiet", "--bare", this.bare(name)]);
      return answer(201, repository(name));
    }
    const [, of = "", branch] = /^\/repos\/(.+)\/branches(?:\/(.+))?$/.exec(url.pathname) ?? [];
    if (this.repositories.has(of)) {
      const refs = git(this.bare(of), "for-each-ref", "--format=%(refname:short) %(objectname)");
      const branches = refs.split("\n").flatMap((ref) => {
        const [name, sha] = ref.split(" ");
        return sha ? [{ name, commit: { sha } }] : [];
      });
      if (!branch) return answer(200, branches);
      const found = branches.find((b) => b.name === branch);
      return found ? answer(200, found) : answer(404, { message: "Branch not found" });
    }
    const name = url.pathname.replace("/repos/", "");
    return this.repositories.has(name)
      ? answer(200, repository(name))
      : answer(404, { message: "Not Found" });
  };

  /** The orchestrator's turn was started by this sender's message. */
  turnBy(from: "user" | "codeden"): void {
    const { orchestration, sessionRepo } = this.services;
    orchestration.loops.turnStarted(sessionRepo.get("orc"), from);
  }

  /** The orchestrator calls a tool. */
  async call(name: string, args: object = {}, signal = new AbortController().signal) {
    const result = await this.services.tools.call(name, args, {
      role: "orchestrator" as Role,
      sessionId: "orc",
      projectId: null,
      caller: "mcp",
      signal,
    });
    // Nothing a tool says may hold the login it used.
    expect(result.text).not.toContain(GH_TOKEN);
    return result;
  }

  /** A call that has to work, and what it answered. */
  async done(name: string, args: object = {}): Promise<Record<string, unknown>> {
    const calling = this.call(name, args);
    if (name === "write_vision") await this.saveVision(calling);
    const result = await calling;
    expect(result.isError, result.text).toBe(false);
    return JSON.parse(result.text) as Record<string, unknown>;
  }

  /**
   * CodeHarden asks about every vision an agent writes (`harden/vision-ask.ts`): the person says
   * yes to it. Never to a card that takes a protection off, which upstream's tests answer.
   */
  private async saveVision(calling: Promise<unknown>): Promise<void> {
    let over = false;
    const end = () => {
      over = true;
    };
    calling.then(end, end);
    const asked = () =>
      this.questions().find(
        (q) => q.status === "open" && this.card(q).includes(`"label":"${HARDEN_SAVE_VISION}"`),
      );
    const card = await waitUntil(() => asked() ?? (over ? "none" : undefined));
    if (card !== "none") await this.answer(card, [HARDEN_SAVE_VISION]);
  }

  /** A call that has to be refused, and why. */
  async refused(name: string, args: object = {}): Promise<string> {
    const result = await this.call(name, args);
    expect(result.isError, result.text).toBe(true);
    return result.text;
  }

  /** A new app: its folder, a README and git, without a commit. */
  async app(): Promise<{ projectId: string; path: string }> {
    const app = await this.done("create_app_project", { name: "To-do" });
    return { projectId: String(app.projectId), path: String(app.path) };
  }

  /** A new app with its first commit, ready for a repository. */
  async committedApp(): Promise<{ projectId: string; path: string }> {
    const app = await this.app();
    const { projectId } = app;
    await this.done("write_vision", { projectId, contents: VISION });
    await this.done("commit_project", { projectId });
    return app;
  }

  /** The cards waiting for the person. */
  questions(): InboxItem[] {
    return this.services.inbox.list({ sessionId: "orc" }).filter((i) => i.kind === "question");
  }

  nextQuestion(after: InboxItem[] = []): Promise<InboxItem> {
    return waitUntil(() => this.questions().find((q) => !after.some((a) => a.id === q.id)));
  }

  /** What a card says, options included. */
  card(item: InboxItem): string {
    return JSON.stringify(this.services.sessionRepo.item("orc", item.itemId ?? ""));
  }

  /** The person answers a card, the way the app sends it. */
  async answer(item: InboxItem, given: string[]): Promise<void> {
    const url = `${this.server.url}/api/inbox/${encodeURIComponent(item.id)}/resolve`;
    const response = { kind: "answer", answers: { q1: given } };
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ status: "resolved", response }),
    });
    expect(res.status).toBe(200);
  }

  /** A call whose question outlives it; returns the open question. */
  async askLater(name: string, args: object): Promise<InboxItem> {
    const before = this.questions();
    const ended = new AbortController();
    const proposed = this.call(name, args, ended.signal);
    const question = await this.nextQuestion(before);
    ended.abort();
    expect(JSON.parse((await proposed).text)).toEqual({ status: "pending" });
    return question;
  }
}
