import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { AgentEvent, RunnerEvent } from "@codeden/contracts";
import type { AgentProcesses, ProviderRegistry, ProviderSession } from "@codeden/providers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAlive } from "../src";
import { AgentRecords, readAgentRecords } from "../src/agent-records";
import { endThenList } from "../src/process/end";
import { endRunner } from "../src/process/end-runner";
import type { ProcessRow } from "../src/process/inside";
import { SessionHost } from "../src/session-host";
import { removeDir, tempDir, waitUntil } from "./helpers";

/**
 * What a stop ends and what it leaves (`src/process/belongs.ts`), with real processes, which end in
 * their own time or not at all: only the system can say what is gone.
 */
const windows = process.platform === "win32";
let programs: string;
beforeAll(() => {
  programs = tempDir("codeden-programs-");
  copyFileSync(process.execPath, join(programs, "original"));
});
afterAll(() => removed(programs));
/** Windows lets go of the folder and the file of a process a moment after it has ended. */
const removed = (dir: string) =>
  waitUntil(() => {
    try {
      removeDir(dir);
    } catch {
      return false;
    }
    return !existsSync(dir);
  }, 20_000);
/** Node by the name of another program. */
function called(name: string): string {
  const file = join(programs, windows ? `${name}.exe` : name);
  if (!existsSync(file)) linkSync(join(programs, "original"), file);
  return file;
}

/** The tests run side by side: most of their time is spent waiting for processes. */
type Finished = { onTestFinished: (done: () => Promise<void>) => void };

const IDLE = "setInterval(() => {}, 1000);";

/** A program an agent starts, apart from it, as a shell's child is: nobody ends it with its parent. */
interface Program {
  /** Node, unless it is given another name. */
  name?: string;
  args?: string[];
  /** Runs this file of the session's folder instead of a script of its own. */
  file?: string;
  /** Works somewhere else than in the session's folder. */
  isElsewhere?: boolean;
  /** The shell that starts it goes on, or has ended before anybody looks. */
  shell?: "stays" | "ends";
}

/**
 * Notes a pid. Folders are left to the environment and to what is inherited, as a real command line
 * does: one that names a folder says that it works there.
 */
const note = (as: string) =>
  `require("fs").writeFileSync(process.env.NOTES + ${JSON.stringify(`/${as}.pid`)}, String(process.pid));`;

/** The code that starts a program and notes its pid under its key. */
function starting(cwd: string, key: string, program: Program): string {
  const { name, args = [], file, isElsewhere, shell } = program;
  const run = (exe: string, given: string, at = "process.cwd()") =>
    `require("child_process").spawn(${exe}, ${given}, { cwd: ${at}, stdio: "ignore", detached: true, windowsHide: true }).unref();`;
  const code = `${note(key)}${IDLE}`;
  if (file) writeFileSync(join(cwd, file), code);
  const given = file
    ? `[require("path").resolve(${JSON.stringify(file)})]`
    : JSON.stringify(["-e", code, "--", ...args]);
  const exe = name ? JSON.stringify(called(name)) : "process.execPath";
  const start = run(exe, given, isElsewhere ? 'require("os").tmpdir()' : undefined);
  if (!shell) return start;
  const goesOn = shell === "stays" ? `${note(`${key}-shell`)}${IDLE}` : "";
  return run("process.execPath", JSON.stringify(["-e", `${start}${goesOn}`]));
}

interface Standin {
  /** How long the agent takes to end once it is told to; null: it never does. */
  endsAfterMs: number | null;
  /** The session never opens. */
  staysOpening?: boolean;
  /** What it has started, by a name for the test. */
  programs?: Record<string, Program>;
  /**
   * What it runs right now, once it is sent a message, after a command that left a shell in the
   * background. `isEnded`: it ends that when its turn is interrupted, and says so; an agent that
   * hangs doesn't.
   */
  command?: { text: string; isEnded: boolean; programs: Record<string, Program> };
  /** It was told to start an MCP server, which ignores that the agent is gone. */
  hasTools?: boolean;
}

/** Sessions of a stand-in for an agent, the way a provider hosts one. */
function hostOf({ onTestFinished }: Finished, standin: Standin) {
  const home = tempDir("codeden-stop-");
  const started = new Set<number>();
  onTestFinished(async () => {
    for (const pid of started) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    await removed(home);
  });
  const events: RunnerEvent[] = [];
  const openSession = async (
    { sessionId, cwd }: { sessionId: string; cwd: string },
    processes: AgentProcesses,
  ): Promise<ProviderSession> => {
    const { endsAfterMs, staysOpening, command } = standin;
    const all = (list: Record<string, Program> = {}) =>
      Object.entries(list).map(([key, program]) => starting(cwd, key, program));
    const shell = (key: string, list?: Record<string, Program>) =>
      `require("child_process").spawn(${JSON.stringify(called("bash"))}, ${JSON.stringify([
        ...["-e", `${all(list).join("")}${note(key)}${IDLE}`],
      ])}, { stdio: "ignore", detached: true, windowsHide: true });`;
    const runs = command
      ? `process.stdin.on("data", (told) => {
          if (String(told).includes("first")) ${shell("earlier")}
          else if (String(told).includes("second")) ${shell("command", command.programs)}
          else for (const key of ["command", "build", "build-shell"])
            process.kill(Number(require("fs").readFileSync(\`\${process.env.NOTES}/\${key}.pid\`, "utf8")), "SIGKILL");
        });`
      : "";
    if (standin.hasTools) writeFileSync(join(cwd, "tools.js"), `${note("tools")}${IDLE}`);
    const tools = standin.hasTools
      ? `require("child_process").spawn(process.execPath, ["tools.js", "--stdio"], { stdio: "ignore", detached: true, windowsHide: true });`
      : "";
    const agent = `${all(standin.programs).join("")}${tools}
      ${note("agent")}${IDLE}
      ${runs}
      ${endsAfterMs === null ? "" : `process.stdin.on("end", () => setTimeout(() => process.exit(0), ${endsAfterMs}));`}`;
    const child = spawn(process.execPath, ["-e", agent], {
      cwd,
      env: { ...process.env, NOTES: cwd },
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    });
    processes.watch(child);
    if (standin.staysOpening && staysOpening)
      await new Promise((_, failed) => child.once("exit", failed));
    const queue: AgentEvent[] = [];
    let wake = () => {};
    let isOver = false;
    const say = (...said: unknown[]) => {
      queue.push(...(said as AgentEvent[]));
      wake();
    };
    return {
      // Over as soon as it is closed, long before the process is.
      events: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const next = queue.shift();
            if (next) yield next;
            else if (isOver) return;
            else
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
          }
        },
      },
      send: async () => {
        const at = { threadId: "t", turnId: "u" };
        const about = { kind: "tool_call", toolKind: "command", toolName: "Bash" };
        const run = (id: string, status: string, text?: string) => ({
          type: status === "in_progress" ? "item.started" : "item.completed",
          ...at,
          item: { id, status, ...about, command: text },
        });
        say({ type: "thread.started", thread: { id: "t" } }, { type: "turn.started", ...at });
        say(run("1", "in_progress", "npm run dev"));
        child.stdin.write("first\n");
        await waitUntil(() => existsSync(join(cwd, "earlier.pid")), 30_000);
        say(run("1", "completed", "npm run dev"));
        // Where a start is told in whole seconds, a command right after another is in doubt.
        await new Promise((resolve) => setTimeout(resolve, windows ? 100 : 1_100));
        say(run("2", "in_progress", command?.text));
        child.stdin.write("second\n");
      },
      interrupt: async () => {
        if (!command?.isEnded) return new Promise(() => {});
        child.stdin.write("interrupt\n");
        await waitUntil(() => !isAlive(Number(readFileSync(join(cwd, "command.pid"), "utf8"))));
        const at = { threadId: "t", turnId: "u" };
        const item = { id: "2", kind: "tool_call", toolKind: "command", status: "cancelled" };
        say({ type: "item.completed", ...at, item }, { type: "turn.interrupted", ...at });
      },
      close: async () => {
        isOver = true;
        wake();
        child.stdin.end();
      },
      resumeToken: () => sessionId,
    } as unknown as ProviderSession;
  };
  const registry = { get: () => ({ openSession }), list: () => [] } as unknown as ProviderRegistry;
  const host = new SessionHost(registry, (e) => events.push(e), { graceMs: 600, home });
  /** In a worktree of the session's own, or in the folder given. */
  const start = async (id: string, cwd = join(home, "wt", "demo", id)) => {
    mkdirSync(cwd, { recursive: true });
    const command = {
      ...{ name: "session.start", sessionId: id, providerId: "x", checkpoints: false },
      ...{ options: { sessionId: id, cwd, toolServers: standin.hasTools ? [TOOLS] : [] } },
      ...(standin.command ? { input: { text: "go" } } : {}),
    };
    const opening = host.start(command as unknown as Parameters<typeof host.start>[0]);
    opening.catch(() => {});
    const all = Object.entries({ ...standin.programs, ...standin.command?.programs });
    const shells = all.filter(([, p]) => p.shell === "stays").map(([key]) => `${key}-shell`);
    const ran = standin.command ? ["earlier", "command"] : [];
    if (standin.hasTools) ran.push("tools");
    const keys = ["agent", ...all.map(([key]) => key), ...shells, ...ran];
    const read = (key: string) => {
      const file = join(cwd, `${key}.pid`);
      return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
    };
    const before = new Set(started);
    await waitUntil(() => keys.every((key) => read(key) && !before.has(read(key))), 30_000);
    const pids = Object.fromEntries(keys.map((key) => [key, read(key)]));
    for (const pid of Object.values(pids)) started.add(pid);
    return { opening, pids };
  };
  const exits = () => events.filter((e) => e.kind === "session.process" && e.state === "exited");
  const notices = () =>
    events.flatMap((e) =>
      e.kind === "agent" && e.event.type === "item.completed" && e.event.item.kind === "notice"
        ? [e.event.item.message]
        : [],
    );
  return { home, host, start, exits, notices };
}

const TOOLS = { command: "node", args: ["tools.js", "--stdio"] };

/** The names of those that still run. */
const alive = (pids: Record<string, number>) =>
  Object.keys(pids)
    .filter((key) => isAlive(pids[key] as number))
    .sort();

/** One of each kind that a stop must tell apart, started by the agent itself or a shell. */
const PROGRAMS: Record<string, Program> = {
  server: { shell: "stays" },
  // Its shell has ended: on Windows the worktree it names tells whose it is.
  ...(windows ? { orphan: { file: "server.js", shell: "ends" as const } } : {}),
  headless: { name: "chrome", args: ["--headless"] },
  browser: { name: "msedge", args: ["http://localhost:3000"] },
  editor: { name: "blender" },
  database: { name: "postgres", isElsewhere: true },
  unknown: { name: "frobnicate" },
};
const LEFT = ["browser", "database", "editor", "unknown"];

describe.concurrent("stopping a session", { timeout: 60_000 }, () => {
  it("waits until its agent has ended, and ends what it started, however many stop at once", async (test) => {
    const { host, start, exits, notices } = hostOf(test, {
      endsAfterMs: 300,
      programs: { server: { shell: "stays" } },
    });
    const all = await Promise.all(["a", "b", "c"].map((id) => start(id)));
    const stops = ["a", "b", "c"].map((id) => host.stop(id));
    await waitUntil(() => host.list().every((s) => s.state === "closing"));
    // Its events have ended; the agent hasn't, so nobody is told that it has.
    await new Promise((resolve) => setImmediate(resolve));
    for (const { pids } of all) if (alive(pids).includes("agent")) expect(exits()).toHaveLength(0);
    await Promise.all(stops);
    expect(all.flatMap(({ pids }) => alive(pids))).toEqual([]);
    expect([exits().length, notices()]).toEqual([3, []]);
    await expect(host.stop("a")).rejects.toMatchObject({ code: "unknown_session" });
  });

  it("ends an agent that doesn't, at once by force, and never says so before", async (test) => {
    const { host, start, exits } = hostOf(test, {
      endsAfterMs: null,
      programs: { server: { shell: "stays" } },
    });
    const [slow, forced] = [await start("slow"), await start("forced")];
    let isSaid = false;
    const stopping = host.stop("slow").then(() => {
      isSaid = true;
    });
    while (alive(slow.pids).includes("agent")) {
      expect([isSaid, exits().length]).toEqual([false, 0]);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await stopping;
    await host.stop("forced", { force: true });
    expect([slow, forced].flatMap(({ pids }) => alive(pids))).toEqual([]);
    await waitUntil(() => host.list().length === 0);
  });

  it("ends the agent of a session that is still being opened", async (test) => {
    const { host, start, exits } = hostOf(test, { endsAfterMs: null, staysOpening: true });
    const { opening, pids } = await start("a");
    await host.stop("a");
    expect(alive(pids)).toEqual([]);
    await expect(opening).rejects.toMatchObject({ code: "stopped" });
    expect([host.list(), exits().length]).toEqual([[], 1]);
  });

  it("answers for the session it stopped, and leaves one that is started again right away", async (test) => {
    const { host, start, exits } = hostOf(test, {
      endsAfterMs: 200,
      programs: { server: { shell: "stays" } },
    });
    const first = await start("a");
    const stopping = host.stop("a");
    // A message is refused only once the end was told, which nothing of this agent follows then.
    const message = { name: "session.send", sessionId: "a", input: { text: "x", attachments: [] } };
    const refused = await host.send(message as never).catch((error) => error);
    expect([refused.code, exits().length]).toEqual(["unknown_session", 1]);
    const second = await start("a");
    await second.opening;
    expect(await Promise.race([stopping.then(() => "stopped"), late(20_000)])).toBe("stopped");
    expect(alive(first.pids)).toEqual([]);
    expect(alive(second.pids)).toEqual(["agent", "server", "server-shell"]);
    await host.stop("a");
  });
});

describe.concurrent("what a stop ends of what the agent started", { timeout: 60_000 }, () => {
  it("in its worktree: what runs from there, and never a person's program or a database", async (test) => {
    const { host, start } = hostOf(test, { endsAfterMs: null, programs: PROGRAMS });
    const { pids } = await start("a");
    await host.stop("a");
    expect(alive(pids)).toEqual(LEFT);
  });

  it("in the project's own folder: the agent and its MCP servers and no more, also by force", async (test) => {
    const programs = { build: { shell: "stays" as const }, opened: { name: "msedge" } };
    const others = [...Object.keys(PROGRAMS), "server-shell", "earlier", "opened"];
    const said = ["The agent was stopped. `npm test -- --watch` may still be running."];
    const stops = [
      // It ends its command itself. One that was ended by force may not have, whatever it said.
      { id: "answers", endsAfterMs: 100, isEnded: true, runs: [], told: [] },
      { id: "lingers", endsAfterMs: null, isEnded: true, runs: [], told: said },
      {
        ...{
          id: "hangs",
          endsAfterMs: null,
          isEnded: false,
          runs: ["build", "build-shell", "command"],
        },
        told: said,
      },
    ];
    await Promise.all(
      stops.map(async ({ id, endsAfterMs, isEnded, runs, told }) => {
        const command = { text: "npm test -- --watch", isEnded, programs };
        const standin = { endsAfterMs, programs: PROGRAMS, command, hasTools: true };
        const { home, host, start, notices } = hostOf(test, standin);
        const { pids } = await start(id, join(home, "project"));
        await host.stop(id);
        expect([id, alive(pids), notices()]).toEqual([id, [...others, ...runs].sort(), told]);
      }),
    );
  });

  it("the same when CodeDen is closed", async (test) => {
    const { home, host, start } = hostOf(test, { endsAfterMs: null, programs: PROGRAMS });
    const [own, project] = [await start("a"), await start("b", join(home, "project"))];
    await host.closeAll();
    expect(alive(own.pids)).toEqual(LEFT);
    expect(alive(project.pids)).toEqual([...Object.keys(PROGRAMS), "server-shell"].sort());
  });

  it("nothing that another session in the same worktree may use, until that stops too", async (test) => {
    const { home, host, start } = hostOf(test, {
      endsAfterMs: 100,
      programs: { server: { shell: "stays" } },
    });
    const cwd = join(home, "wt", "demo", "shared");
    const [first, second] = [await start("a", cwd), await start("b", cwd)];
    await host.stop("a");
    expect(alive(first.pids)).toEqual(["server", "server-shell"]);
    expect(alive(second.pids)).toEqual(["agent", "server", "server-shell"]);
    await host.stop("b");
    expect(alive(second.pids)).toEqual([]);
    await waitUntil(() => alive(first.pids).length === 0, 20_000);
  });

  it("of a runner that hangs: its agents and what runs from their worktrees, and no more", async ({
    onTestFinished,
  }) => {
    const home = tempDir("codeden-stop-");
    const agent = (folder: string) => {
      const cwd = join(home, folder);
      mkdirSync(cwd, { recursive: true });
      const code = `${starting(cwd, "server", {})}${starting(cwd, "unknown", { name: "frobnicate" })}${note("agent")}${IDLE}`;
      return { cwd, code, keys: ["agent", "server", "unknown"] };
    };
    const [own, project] = [agent("wt/demo/a"), agent("project")];
    const terminal = { ...agent("terminal"), keys: ["shell", "server"] };
    terminal.code = `${starting(terminal.cwd, "server", {})}${note("shell")}${IDLE}`;
    const all = { own, project, terminal };
    const started = Object.values(all).map(
      ({ cwd, code }, i) =>
        `require("child_process").spawn(${i < 2 ? "process.execPath" : JSON.stringify(called("pwsh"))}, ["-e", ${JSON.stringify(code)}], { cwd: ${JSON.stringify(cwd)}, env: { ...process.env, NOTES: ${JSON.stringify(cwd)} }, stdio: "ignore", detached: true, windowsHide: true });`,
    );
    const runner = spawn(process.execPath, ["-e", `${started.join("")}${IDLE}`], {
      stdio: "ignore",
      windowsHide: true,
    });
    const files = Object.entries(all).flatMap(([name, { cwd, keys }]) =>
      keys.map((key) => [`${name} ${key}`, join(cwd, `${key}.pid`)] as const),
    );
    await waitUntil(() => files.every(([, f]) => existsSync(f) && readFileSync(f, "utf8")), 30_000);
    const pids: Record<string, number> = { runner: runner.pid as number };
    for (const [name, file] of files) pids[name] = Number(readFileSync(file, "utf8"));
    onTestFinished(async () => {
      for (const pid of Object.values(pids)) if (isAlive(pid)) process.kill(pid, "SIGKILL");
      await removed(home);
    });
    const rows = await endThenList([]);
    const rowOf = (name: string) => rows.find((r) => r.pid === pids[name]) as ProcessRow;
    mkdirSync(join(home, "runner"));
    new AgentRecords(home).save(
      (
        [
          ["own", true],
          ["project", false],
        ] as const
      ).map(([name, isInWorktree]) => {
        const { pid, startedAt } = rowOf(`${name} agent`);
        return { cwd: all[name].cwd, isInWorktree, running: [{ pid, startedAt: startedAt ?? 0 }] };
      }),
    );
    await endRunner(rowOf("runner"), readAgentRecords(home));
    expect(alive(pids)).toEqual([
      ...["own unknown", "project server", "project unknown"],
      ...["terminal server", "terminal shell"],
    ]);
  });

  it("never what has the id of a process that is gone", async ({ onTestFinished }) => {
    const child = spawn(process.execPath, ["-e", IDLE], { stdio: "ignore", windowsHide: true });
    const pid = child.pid as number;
    onTestFinished(() => void child.kill());
    const own = (await endThenList([])).find((r) => r.pid === pid);
    const startedAt = own?.startedAt as number;
    await endThenList([{ pid, startedAt: startedAt - 60_000 }]);
    expect(isAlive(pid)).toBe(true);
    const rows = await endThenList([{ pid, startedAt }]);
    expect([isAlive(pid), rows.some((r) => r.pid === pid)]).toEqual([false, false]);
  });
});

const late = (ms: number) => new Promise((resolve) => setTimeout(() => resolve("too late"), ms));
