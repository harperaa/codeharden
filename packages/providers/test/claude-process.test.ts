import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterAll, expect, it } from "vitest";
import { AgentProcesses } from "../src";
import { ClaudeSession } from "../src/claude/session";

/**
 * Claude Code's process, through the real SDK with a command line that stands in for it: known
 * from its start, and gone when the system says so, not when the session is closed.
 */
const dir = mkdtempSync(join(tmpdir(), "codeden-claude-"));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const ANSWER = `
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    const response = { subtype: "success", request_id: m.request_id, response: { commands: [], models: [] } };
    process.stdout.write(JSON.stringify({ type: "control_response", response }) + "\\n");
  }`;

/** `onUser` runs when the first message arrives; it ends 400 ms after it is told to. */
function open(name: string, onUser: string) {
  const script = join(dir, `${name}.mjs`);
  writeFileSync(
    script,
    `import { createInterface } from "node:readline";
    const lines = createInterface({ input: process.stdin });
    lines.on("line", (line) => {${ANSWER}
      if (m.type === "user") { ${onUser} }
    });
    lines.on("close", () => setTimeout(() => process.exit(0), 400));`,
  );
  const processes = new AgentProcesses();
  const events: AgentEvent[] = [];
  const options = { sessionId: name, role: "agent", cwd: dir, autonomy: "auto", planMode: false };
  const session = new ClaudeSession(
    { ...options, mcpServers: [], additionalDirectories: [] } as SessionOptions,
    { executable: { kind: "node-script", path: process.execPath, script }, processes, query },
  );
  void (async () => {
    for await (const event of session.events) events.push(event);
  })();
  return { session, processes, events };
}

it("runs on after its session is closed, until it has ended", async () => {
  const { session, processes } = open("slow", "");
  await session.send({ text: "hi", attachments: [] });
  expect(processes.running()).toHaveLength(1);
  await session.close();
  expect(processes.running()).toHaveLength(1);
  expect(await processes.gone(10_000)).toBe(true);
  const [{ pid } = { pid: 0 }] = processes.all();
  expect(() => process.kill(pid, 0)).toThrow();
});

it("says what it wrote as it crashed, and is known again when it is started again", async () => {
  const crash = 'process.stderr.write("no such model\\n"); process.exit(3);';
  const { session, processes, events } = open("crash", crash);
  for (const turn of [1, 2]) {
    await session.send({ text: "hi", attachments: [] });
    expect(await processes.gone(10_000)).toBe(true);
    const failed = () => events.filter((e) => e.type === "turn.failed");
    while (failed().length < turn) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(processes.all()).toHaveLength(turn);
    expect(failed().at(-1)).toMatchObject({
      error: { message: "Claude Code process exited with code 3. stderr: no such model" },
    });
  }
  await session.close();
});

it("leaves a program that writes to the same stderr running when it ends", async () => {
  const note = join(dir, "server.pid");
  const server = `require("fs").writeFileSync(${JSON.stringify(note)}, String(process.pid)); setInterval(() => process.stderr.write("."), 20);`;
  const { session, processes } = open(
    "server",
    `import("node:child_process").then(({ spawn }) =>
      spawn(process.execPath, ["-e", ${JSON.stringify(server)}], { cwd: ${JSON.stringify(tmpdir())}, stdio: ["ignore", "ignore", "inherit"], detached: true, windowsHide: true }).unref());`,
  );
  await session.send({ text: "hi", attachments: [] });
  while (!existsSync(note) || !readFileSync(note, "utf8"))
    await new Promise((resolve) => setTimeout(resolve, 20));
  const pid = Number(readFileSync(note, "utf8"));
  try {
    await session.close();
    expect(await processes.gone(10_000)).toBe(true);
    // Longer than the end of the agent waits for the rest of its stderr.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(() => process.kill(pid, 0)).not.toThrow();
  } finally {
    process.kill(pid, "SIGKILL");
  }
});
