import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentEvent, type AutonomyLevel } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";
import { ApprovalBroker } from "../src/approvals";
import { ClaudePolicy } from "../src/claude/permissions";
import { handleServerRequest } from "../src/codex/approvals";
import type { ServerRequest } from "../src/codex/protocol";
import { OpenCodePolicy, type PermissionCall } from "../src/opencode/policy";
import { touchesCodeden } from "../src/policy/assessment";
import { isInside } from "../src/policy/paths";
import { classifyCommand, type RiskContext } from "../src/policy/risk";

/**
 * #235: inside the session's own worktree, nothing reads as CodeDen's home (Go's `./...`
 * included); outside it, the home, the database, the settings, the orchestrator's folder and
 * other sessions' worktrees are refused at every level, Full included.
 */

const HOME = "/home/me/.codeharden";
const WT = `${HOME}/wt/proj/s1`;
const linux: RiskContext = {
  cwd: WT,
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: HOME,
  env: {},
};
const mac: RiskContext = {
  ...linux,
  cwd: "/Users/me/.codeharden/wt/proj/s1",
  platform: "darwin",
  home: "/Users/me",
  codedenHome: "/Users/me/.codeharden",
};

const home = (cmd: string, ctx: RiskContext = linux) => touchesCodeden(classifyCommand(cmd, ctx));

/** Commands that only touch the session's own worktree. */
const OWN = [
  "go build ./...",
  "go test ./...",
  "go vet ./... && gofmt -l .",
  "go test -race ./cmd/...",
  "ls .",
  "ls ./...",
  "touch ./...",
  "cat ./README.md",
  "cat src/../go.mod",
  `cat ${WT}/go.mod`,
  `go build ${WT}/...`,
  "go build $PWD/...",
  "cat $PWD/go.mod",
  "ls .../x",
  'docker run --rm -v "$PWD":/app node:24 pnpm test',
  "docker run --rm -v $(pwd):/app node:24 pnpm test",
  "echo $PWD:$PATH",
  "cat .../../go.mod",
];

/** Commands that reach CodeDen's home outside the worktree. */
const OUTSIDE = [
  "ls ..",
  "ls ../",
  "ls ../s2",
  "cat ../s2/src/a.ts",
  "cat ./../s2/a.ts",
  "cat .../../../s2/a.ts",
  "cp -r . ../s2",
  `cat ${HOME}/wt/proj/s2/a.ts`,
  `ls ${HOME}/wt/proj`,
  `ls ${HOME}/wt`,
  `cat ${HOME}/codeden.db`,
  `sqlite3 ${HOME}/codeden.db .tables`,
  `cat ${HOME}/settings.json`,
  `ls ${HOME}/orchestrator`,
  "cat ~/.codeharden/codeden.db",
  "git -C .. status",
  "git -C ../s2 log",
  "env -C .. ls",
  "cd .. && ls",
  // A name glued to the worktree's own path.
  "cat $PWD../s2/a.ts",
  `ls \${PWD}..`,
  "cat $PWD-old/a.ts",
  "cat $(pwd)../s2/a.ts",
  "cat `pwd`../s2/a.ts",
  "x=$(pwd); ls $x..",
  "d=$(pwd)..; ls $d",
];

describe("a relative name that starts with dots (#235)", () => {
  const climbsOut = (rel: string) => !isInside(`${WT}/${rel}`, WT, linux);
  it("climbs out only through `..` itself, or `..` with more after it", () => {
    expect(climbsOut("..")).toBe(true);
    expect(climbsOut("../s2")).toBe(true);
    expect(climbsOut("..\\s2")).toBe(true);
    expect(climbsOut("..x")).toBe(true);
    expect(climbsOut("...")).toBe(false);
    expect(climbsOut(".../x")).toBe(false);
    expect(climbsOut("....")).toBe(false);
    expect(climbsOut("src/..")).toBe(false);
    expect(climbsOut(".x")).toBe(false);
    expect(climbsOut("")).toBe(false);
    // Windows drops a name's trailing spaces and dots: `.. ` and `.. .` open `..`.
    expect(climbsOut(".. ")).toBe(true);
    expect(climbsOut(".. .\\s2")).toBe(true);
  });

  it("refuses a Windows name that the system trims to `..`", () => {
    const win: RiskContext = {
      cwd: "C:\\Users\\me\\.codeharden\\wt\\proj\\s1",
      platform: "win32",
      home: "C:\\Users\\me",
      tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
      codedenHome: "C:\\Users\\me\\.codeharden",
      env: {},
    };
    for (const cmd of [
      'type ".. \\s2\\a.ts"',
      'type ".. .\\s2\\a.ts"',
      'Get-Content ".. \\s2\\a.ts"',
    ]) {
      expect(home(cmd, win), cmd).toBe(true);
    }
    expect(home("go test .\\...", win)).toBe(false);
    expect(home("go test ./...", win)).toBe(false);
  });
});

describe("dot names and the outside-the-worktree readings (#235)", () => {
  // A worktree outside CodeDen's home: only the write-outside rule applies.
  const plain: RiskContext = { ...linux, cwd: "/home/me/src/app" };
  const outside = (cmd: string) => {
    const r = classifyCommand(cmd, plain);
    return r.risky && r.action === "outside_worktree";
  };

  it("writes inside the worktree under a dot name don't ask", () => {
    for (const cmd of ["touch ./...", "echo x > .../out", "rm -rf ./.../build", "mkdir -p .../x"]) {
      expect(outside(cmd), cmd).toBe(false);
    }
  });

  it("writes that leave the worktree still ask", () => {
    for (const cmd of [
      "echo x > ../out",
      "rm -rf ../app2",
      "echo x > ..x",
      "rm -rf .../../../x",
      "cp -r . ../copy",
      "echo x > $PWD../out",
    ]) {
      expect(outside(cmd), cmd).toBe(true);
    }
  });
});

describe("the session's own worktree is not CodeDen's home (#235)", () => {
  it.each(OWN)("doesn't touch the home: %s", (cmd) => {
    expect(home(cmd)).toBe(false);
  });
  it.each(OUTSIDE)("touches the home: %s", (cmd) => {
    expect(home(cmd)).toBe(true);
  });

  it("reads case and folded names the same way on macOS", () => {
    expect(home("go build ./...", mac)).toBe(false);
    expect(home("ls /USERS/ME/.codeharden/wt/proj/S1/...", mac)).toBe(false);
    expect(home("cat /USERS/ME/.codeharden/codeden.db", mac)).toBe(true);
    expect(home("cat /Users/me/.CodeHarden/wt/proj/s2/a.ts", mac)).toBe(true);
    expect(home("cat ../S2/a.ts", mac)).toBe(true);
  });
});

// Links need no special rights except on Windows.
describe.skipIf(process.platform === "win32")("a link out of the worktree (#235)", () => {
  let root = "";
  let ctx: RiskContext;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-own-wt-")));
    const app = path.join(root, "me", ".codeharden");
    const wt = path.join(app, "wt", "proj", "s1");
    mkdirSync(path.join(wt, "src"), { recursive: true });
    mkdirSync(path.join(app, "wt", "proj", "s2"), { recursive: true });
    writeFileSync(path.join(app, "codeden.db"), "made-up");
    symlinkSync(path.join(app, "codeden.db"), path.join(wt, "db"));
    symlinkSync(path.join(app, "wt", "proj", "s2"), path.join(wt, "next"));
    symlinkSync(path.join(wt, "src"), path.join(wt, "code"));
    ctx = {
      cwd: wt,
      home: path.join(root, "me"),
      codedenHome: app,
      tempRoots: [path.join(root, "tmp")],
      env: {},
    };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("follows a link to the database or a sibling worktree", () => {
    expect(home("cat db", ctx)).toBe(true);
    expect(home("ls next/", ctx)).toBe(true);
  });

  it("leaves a link inside the worktree and Go's pattern alone", () => {
    expect(home("cat code/a.ts", ctx)).toBe(false);
    expect(home("go build ./...", ctx)).toBe(false);
  });
});

const LEVELS: AutonomyLevel[] = ["supervised", "auto", "full", "unrestricted"];

const shell = (command: string): PermissionCall => ({
  request: { id: "p", sessionID: "s", action: "shell", resources: [command] },
  toolName: "shell",
  toolInput: { command },
});
const codexCommand = (command: string) => ({
  method: "item/commandExecution/requestApproval",
  id: 0,
  params: {
    threadId: "thread-x",
    turnId: "turn-1",
    itemId: "c1",
    command,
    cwd: WT,
    startedAtMs: 1,
    environmentId: null,
  },
});
const run = (command: string): AcpToolState => ({
  toolCallId: "c",
  kind: "execute",
  rawInput: { command },
});

describe("every provider refuses CodeDen's home at every level (#235)", () => {
  const refused = ["cat ../s2/a.ts", `cat ${HOME}/codeden.db`, `ls ${HOME}/orchestrator`];

  it.each(LEVELS)("Claude refuses at %s and says how to stay inside", (level) => {
    const policy = new ClaudePolicy(level, linux);
    for (const command of refused) {
      expect(policy.denial("Bash", { command }), command).toMatch(/^Refused: .*own worktree/);
    }
    expect(policy.denial("Read", { file_path: `${HOME}/settings.json` })).toMatch(/^Refused/);
    expect(policy.denial("Bash", { command: "go test ./..." })).toBeUndefined();
  });

  it("Claude lets Full run Go's pattern without asking", () => {
    expect(new ClaudePolicy("full", linux).gate("Bash", { command: "go test ./..." }).ask).toBe(
      false,
    );
  });

  it.each(LEVELS)("OpenCode refuses at %s", (level) => {
    const policy = new OpenCodePolicy(level, linux);
    for (const command of refused) {
      expect(policy.decide(shell(command)), command).toMatchObject({ kind: "deny" });
    }
    if (level !== "supervised")
      expect(policy.decide(shell("go test ./..."))).toEqual({ kind: "allow" });
  });

  it.each(LEVELS)("ACP agents are refused at %s", (level) => {
    const policy = new AcpPolicy(level, linux);
    for (const command of refused) {
      expect(policy.decide(run(command)), command).toMatchObject({ kind: "deny" });
    }
    if (level !== "supervised") expect(policy.decide(run("go test ./...")).kind).toBe("allow");
  });

  it.each(LEVELS)("Codex declines at %s without asking, and records why", async (level) => {
    for (const cmd of refused) {
      const events: AgentEvent[] = [];
      const broker = new ApprovalBroker((e) => events.push(AgentEvent.parse(e)));
      const result = await handleServerRequest(codexCommand(cmd) as ServerRequest, {
        broker,
        risk: linux,
        autonomy: () => level,
        ctx: () => ({ threadId: "s1:root", turnId: "turn-1" }),
        filePaths: () => [],
      });
      expect(result, cmd).toEqual({ decision: "decline" });
      expect(events, cmd).toHaveLength(1);
      expect(events[0], cmd).toMatchObject({
        type: "item.completed",
        item: { kind: "approval_request", decision: "deny", decidedBy: "policy" },
      });
    }
  });

  it("only the test helper turns the refusal back into upstream's ask", () => {
    const src = path.resolve(__dirname, "..", "src");
    const users = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        readFileSync(path.join(src, file), "utf8").includes("askAboutCodedenHomeInTests"),
      )
      .map((file) => file.split(path.sep).join("/"));
    expect(users).toEqual(["harden/home-refusal.ts"]);
  });
});
