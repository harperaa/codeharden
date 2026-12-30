import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentTree, CLEAR } from "../src/process/agent-tree";
import { isWork } from "../src/process/belongs";
import { isSameStart, type Round } from "../src/process/end";
import type { ProcessRow } from "../src/process/inside";
import { processesStillInside } from "../src/process/worktree-processes";
import { setPlatform } from "./helpers";

/**
 * Issue #608: Windows doesn't report another process's working directory, and CodeDen no longer
 * reads it from the process's memory (antivirus flagged that as malware). What a session's agent
 * left running is told by its process tree instead. The tables are scripted; `process.platform`
 * reads "win32" while the tests run, so the rule is Windows' on every host.
 */
const windows = process.platform === "win32";
let realPlatform = () => {};
beforeAll(() => {
  realPlatform = setPlatform("win32");
});
afterAll(() => realPlatform());
const p = (win: string) => (windows ? win : win.replace(/^C:/, "").replace(/\\/g, "/"));

const HOME = p("C:\\Users\\me\\.codeden");
const WT_A = join(HOME, "wt", "demo", "aaaa1111");
const NODE = p("C:\\Program Files\\nodejs\\node.exe");
const BASH = p("C:\\Program Files\\Git\\usr\\bin\\bash.exe");

/** When this (runner) process started, as `endProcessesInside` computes it. */
const RUNNER_STARTED_AT = Date.now() - process.uptime() * 1000;
const RUNNER = process.pid;
const TERMINAL = 500;

const row = (pid: number, ppid: number, extra: Partial<ProcessRow> = {}): ProcessRow => ({
  pid,
  ppid,
  exe: null,
  commandLine: null,
  cwd: null,
  startedAt: RUNNER_STARTED_AT + pid,
  ...extra,
});

/** No working directories and no paths naming the worktree: only the tree can tell. */
const before: ProcessRow[] = [
  row(47_000, 1, { exe: p("C:\\Program Files\\CodeDen\\CodeDen.exe"), startedAt: 0 }),
  row(RUNNER, 47_000, { exe: NODE, startedAt: RUNNER_STARTED_AT }),
  // Session A's agent, with a shell running a dev server and a Python server ...
  row(300, RUNNER, { exe: p("C:\\Users\\me\\.local\\bin\\claude.exe") }),
  row(301, 300, { exe: BASH }),
  row(302, 301, { exe: NODE, commandLine: "node server.js" }),
  row(303, 301, { exe: p("C:\\Python313\\python.exe"), commandLine: "python -m http.server" }),
  // ... and a shell that opened an editor, with a terminal the person works in.
  row(305, 300, { exe: BASH }),
  row(306, 305, { exe: p("C:\\Users\\me\\AppData\\Local\\Programs\\VS Code\\Code.exe") }),
  row(307, 306, { exe: BASH }),
  // Session B's agent, which stops at the same time.
  row(400, RUNNER, { exe: p("C:\\Users\\me\\.local\\bin\\claude.exe") }),
  row(401, 400, { exe: BASH }),
  row(402, 401, { exe: NODE, commandLine: "node server.js" }),
  // A CodeDen terminal, and what was started from it.
  row(TERMINAL, RUNNER, { exe: p("C:\\Program Files\\PowerShell\\7\\pwsh.exe") }),
  row(501, TERMINAL, { exe: NODE }),
  // A dev server whose shell had exited long before: whose it is, nobody can tell.
  row(601, 600, { exe: NODE, commandLine: "node server.js" }),
];
/**
 * Both agents have ended, and their shells with them. Meanwhile A's server started another
 * process, and the pid of A's shell belongs to a program of somebody else's, with a child.
 */
const after: ProcessRow[] = [
  ...before.filter((r) => ![300, 301, 400, 401].includes(r.pid)),
  row(302.5, 302, { exe: NODE, commandLine: "node worker.js" }),
  row(301, 1, { startedAt: RUNNER_STARTED_AT + 5_000 }),
  row(900, 301, { startedAt: RUNNER_STARTED_AT + 6_000 }),
];

describe("what an agent started, on Windows (#608)", () => {
  /** The tree of the agent `pid`, looked at while it ran; `rows` is the world it ends. */
  async function treeOf(pid: number, table = async () => world.rows) {
    const agent = {
      pid,
      startedAt: RUNNER_STARTED_AT + pid,
      endedAt: undefined as number | undefined,
    };
    const round: Round = async (ends) => {
      const isEnded = (r: ProcessRow) =>
        ends.some((e) => e.pid === r.pid && isSameStart(e.startedAt, r.startedAt));
      world.ended.push(...world.rows.filter(isEnded).map((r) => r.pid));
      world.rows = world.rows.filter((r) => !isEnded(r) || r.pid === world.resists);
      return table();
    };
    const tree = new AgentTree(() => [agent], { dir: WT_A, round, server: () => 47_000 });
    await tree.look();
    agent.endedAt = RUNNER_STARTED_AT + 4_000;
    return tree;
  }
  let world: { rows: ProcessRow[]; ended: number[]; resists?: number };
  beforeEach(() => {
    world = { rows: before, ended: [] };
  });
  const ended = () => world.ended.sort((a, b) => a - b);
  const nothing = CLEAR;

  it("ends all of it and nothing else, also when two stop at once", async () => {
    const [a, b] = [await treeOf(300), await treeOf(400)];
    world.rows = after;
    // Not the editor, nor the terminal in it, nor what goes by a pid that A's shell once had.
    expect(await a.end("worktree", 5_000)).toEqual(nothing);
    expect(ended()).toEqual([302, 302.5, 303, 305]);
    expect(await b.end("worktree", 5_000)).toEqual(nothing);
    expect(ended()).toEqual([302, 302.5, 303, 305, 402]);
  });

  it("leaves what another program started that had the id of one of its own", async () => {
    const tree = await treeOf(300);
    // Its server has ended. Another program had that id since, started a server and ended too.
    world.rows = before.filter((r) => r.pid !== 302);
    await tree.look();
    const server = { exe: NODE, commandLine: "node server.js", startedAt: Date.now() + 60_000 };
    world.rows = [...world.rows, row(900, 302, server)];
    await tree.end("worktree", 5_000);
    expect(ended()).not.toContain(900);
  });

  it("says what may still run when the processes can't be listed any more", async () => {
    let isBroken = false;
    const tree = await treeOf(300, async () => {
      if (isBroken) throw new Error("no PowerShell here");
      return world.rows;
    });
    isBroken = true;
    const { programs, isUnsure } = await tree.end("worktree", 5_000);
    expect([programs.length, isUnsure]).toEqual([4, true]);
    // Once they can, it is ended then, what was started meanwhile too.
    world = { rows: after, ended: [] };
    isBroken = false;
    expect(await tree.end("worktree", 5_000)).toEqual(nothing);
    expect(ended()).toEqual([302, 302.5, 303, 305]);
  });

  it("never says that it is gone while something still runs", async () => {
    const tree = await treeOf(400);
    world = { rows: after, ended: [], resists: 402 };
    expect((await tree.end("worktree", 5_000)).programs).toEqual(["node (402)"]);
  });
});

describe("what runs from a worktree, on Windows", () => {
  it("is told by its program and its command line, and left when neither says so", () => {
    const works = (exe: string, commandLine: string | null, extra: Partial<ProcessRow> = {}) =>
      isWork(row(1, 2, { exe, commandLine, ...extra }), { dir: "C:\\wt\\a1", windows: true });
    const PYTHON = "C:\\Users\\me\\AppData\\Local\\Programs\\Python\\Python313";
    const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const work: [string, string][] = [
      [BASH, "bash.exe -c \"source /c/Users/me/.claude/snapshot.sh && eval 'npm run dev'\""],
      [
        NODE,
        '"C:\\Program Files\\nodejs\\node.exe" "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js" run dev',
      ],
      [NODE, "node C:\\wt\\a1\\node_modules\\vite\\bin\\vite.js"],
      ["C:\\wt\\a1\\node_modules\\electron\\dist\\electron.exe", "electron.exe ."],
      [`${PYTHON}\\python.exe`, `python.exe "${PYTHON}\\Scripts\\uvicorn.exe" main:app`],
      ["C:\\Users\\me\\AppData\\Local\\Temp\\go-build12\\b001\\exe\\main.exe", "main.exe"],
      [CHROME, "chrome.exe --headless=new --remote-debugging-port=0"],
      ["C:\\pg\\bin\\postgres.exe", "postgres.exe -D C:\\wt\\a1\\.data"],
    ];
    for (const [exe, line] of work) expect([line, works(exe, line)]).toEqual([line, true]);
    const others: [string, string | null, Partial<ProcessRow>?][] = [
      [CHROME, "chrome.exe http://localhost:3000"],
      ["C:\\pg\\bin\\postgres.exe", "postgres.exe -D C:\\data"],
      ["C:\\Program Files\\Adobe\\Photoshop.exe", "Photoshop.exe C:\\wt\\a1\\logo.psd"],
      [`${PYTHON}\\python.exe`, "python.exe C:\\ComfyUI\\main.py"],
      [NODE, "node.exe D:\\git\\bun\\Scripts\\server.js"],
      ["C:\\jdk\\bin\\java.exe", "java.exe -cp C:\\Users\\me\\.gradle\\launcher.jar GradleDaemon"],
      ["C:\\tools\\ollama.exe", "ollama.exe serve"],
      ["C:\\tools\\something.exe", "something.exe C:\\wt\\a1\\file"],
      [NODE, null],
      // A console that somebody can see.
      ["C:\\Windows\\System32\\cmd.exe", "cmd.exe /k npm run dev", { hasWindow: true }],
    ];
    for (const [exe, line, extra] of others)
      expect([exe, line, works(exe, line, extra)]).toEqual([exe, line, false]);
  });
});

describe("what an agent started, elsewhere", () => {
  const WT = "/home/me/.codeden/wt/demo/aaaa1111";
  const linux = (pid: number, ppid: number, exe: string, cwd = WT, commandLine = exe) =>
    row(pid, ppid, { exe, cwd, commandLine });
  /** Scripted: an orphan has another parent there, and every process tells where it works. */
  it("is told by where it works, and never takes the next agent of the session with it", async () => {
    const undo = setPlatform("linux");
    try {
      const started = [
        linux(301, 300, "/usr/bin/bash", WT, "bash -c npm run dev"),
        linux(302, 301, "/usr/bin/node", WT, "node server.js"),
        linux(303, 301, "/usr/lib/postgresql/17/bin/postgres", "/var/lib/postgresql/17"),
        linux(304, 300, "/usr/bin/redis-server"),
        linux(305, 300, "/usr/bin/gimp"),
        linux(306, 300, "/usr/bin/node", "/home/me/other", "node server.js"),
      ];
      let rows = [linux(RUNNER, 1, "/usr/bin/node", "/"), linux(300, RUNNER, "/bin/claude")];
      rows.push(...started);
      const agent = { pid: 300, startedAt: 0, endedAt: undefined as number | undefined };
      const ended: number[] = [];
      const round: Round = async (ends) => {
        ended.push(...ends.map((e) => e.pid));
        rows = rows.filter((r) => !ended.includes(r.pid));
        return rows;
      };
      const tree = new AgentTree(() => [agent], { dir: WT, round, spared: () => [310] });
      await tree.look();
      agent.endedAt = 1;
      // The agent has ended, what it started was adopted, and the session was started again.
      rows = [linux(RUNNER, 1, "/usr/bin/node", "/"), ...started.map((r) => ({ ...r, ppid: 1 }))];
      rows.push(linux(310, RUNNER, "/bin/claude"), linux(311, 310, "/usr/bin/node"));
      expect((await tree.end("worktree", 5_000)).programs).toEqual([]);
      expect(ended.sort()).toEqual([301, 302, 304]);
    } finally {
      undo();
    }
  });
});

describe("naming a process in a message or the log", () => {
  it("names its program alone, never its arguments, which can hold secrets", async () => {
    const script = join(WT_A, "server.js");
    const rows = [
      row(701, 1, { commandLine: `"${NODE}" ${script} --token=s3cret` }),
      row(702, 1, { commandLine: `node ${script} --token=s3cret` }),
      // A quote that doesn't close: where the program ends can't be told.
      row(703, 1, { commandLine: `"${NODE} ${script} --token=s3cret` }),
    ];
    expect(await processesStillInside(WT_A, async () => rows)).toEqual([
      "node.exe (701)",
      "node (702)",
      "? (703)",
    ]);
  });
});
