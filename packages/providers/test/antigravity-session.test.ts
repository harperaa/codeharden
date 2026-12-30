import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, RuntimeResponse, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { AntigravityAdapter } from "../src/antigravity/adapter";

const fakeAntigravity = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-antigravity", "antigravity.mjs"),
};

type Logged = { method: string; params: Record<string, unknown> & { outcome?: unknown } };
let dir: string;
const logFile = () => join(dir, "acp.log");
const logged = (method?: string): Logged[] =>
  existsSync(logFile())
    ? readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Logged)
        .filter((m) => !method || m.method === method)
    : [];

type Step = Record<string, unknown>;
/** Antigravity CLI's options: an "always" option where it offers one, then allow and cancel. */
const permission = (toolCall: Record<string, unknown>): Step => ({
  request: "session/request_permission",
  params: {
    toolCall: { status: "pending", ...toolCall },
    options: [
      { optionId: "proceed_always", name: "Always allow", kind: "allow_always" },
      { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
      { optionId: "cancel", name: "Reject", kind: "reject_once" },
    ],
  },
});
const mcpCall = (id: string, server: string, tool: string): Step =>
  permission({
    toolCallId: id,
    kind: "other",
    title: `${server}: ${tool}`,
    rawInput: { server, tool },
  });

const codeden = {
  transport: "http" as const,
  name: "codeden",
  url: "http://127.0.0.1:4000/mcp",
  headers: { Authorization: "Bearer test" },
  trusted: true,
};

function options(script: Step[], extra: Partial<SessionOptions> = {}): SessionOptions {
  const file = join(dir, `script-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(script));
  return {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    ...extra,
    env: {
      HOME: dir,
      USERPROFILE: dir,
      FAKE_ANTIGRAVITY_LOG: logFile(),
      FAKE_ANTIGRAVITY_SCRIPT: file,
      ...extra.env,
    },
  };
}

const isTurnEnd = (e: AgentEvent) =>
  e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted";

type Request = ItemOf<"approval_request"> | ItemOf<"user_question">;

/** Reads a session's events, answering approvals with `answer`. */
class Reader {
  readonly all: AgentEvent[] = [];
  private readonly it: AsyncIterator<AgentEvent>;
  answer: (item: Request) => RuntimeResponse | undefined = () => ({
    kind: "approval",
    decision: "allow_once",
  });

  constructor(private readonly session: ProviderSession) {
    this.it = session.events[Symbol.asyncIterator]();
  }

  async until(match: (e: AgentEvent) => boolean): Promise<AgentEvent> {
    for (;;) {
      const next = await this.it.next();
      if (next.done) throw new Error("event stream ended");
      const e = next.value;
      this.all.push(e);
      if (
        e.type === "item.started" &&
        (e.item.kind === "approval_request" || e.item.kind === "user_question")
      ) {
        const response = this.answer(e.item);
        if (response) await this.session.respond(e.item.requestId, response);
      }
      if (match(e)) return e;
    }
  }

  async turn(text: string): Promise<AgentEvent[]> {
    const from = this.all.length;
    await this.session.send({ text, attachments: [] });
    await this.until(isTurnEnd);
    return this.all.slice(from);
  }
}

const sessions: ProviderSession[] = [];
async function open(script: Step[], extra: Partial<SessionOptions> = {}) {
  const adapter = new AntigravityAdapter({ executable: fakeAntigravity });
  const session = await adapter.openSession(options(script, extra));
  sessions.push(session);
  return { session, reader: new Reader(session), adapter };
}

const completedOf = (events: AgentEvent[], kind: string) =>
  events.flatMap((e) => (e.type === "item.completed" && e.item.kind === kind ? [e.item] : []));
const answers = () =>
  logged("answer:session/request_permission").map((m) => m.params.outcome as unknown);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-antigravity-"));
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

describe("Antigravity CLI session over ACP", () => {
  it("trusts CodeDen's own MCP tools even read-only, and asks about others", async () => {
    const readOnly = await open([mcpCall("m1", "codeden", "report_progress")], {
      mcpServers: [codeden],
      autonomy: "read_only",
    });
    readOnly.reader.answer = () => {
      throw new Error("CodeDen's own tools never ask");
    };
    const quiet = await readOnly.reader.turn("Report");
    expect(answers()).toEqual([{ outcome: "selected", optionId: "proceed_once" }]);
    // Allowed silently: no decision recorded, and never an "always" option.
    expect(completedOf(quiet, "approval_request")).toEqual([]);

    const supervised = await open([mcpCall("m2", "github", "create_issue")], {
      mcpServers: [codeden, { transport: "http", name: "github", url: "http://localhost:3000" }],
      autonomy: "supervised",
    });
    const asked: Request[] = [];
    supervised.reader.answer = (item) => {
      asked.push(item);
      return { kind: "approval", decision: "deny" };
    };
    await supervised.reader.turn("File it");
    expect(asked).toMatchObject([{ kind: "approval_request", title: "Run github: create_issue" }]);
    expect(answers().at(-1)).toEqual({ outcome: "selected", optionId: "cancel" });
  });

  it("judges a shell command in the folder Antigravity CLI names for it", async () => {
    const { reader } = await open(
      [
        permission({
          toolCallId: "sh",
          kind: "execute",
          title: "pnpm test",
          rawInput: { command: "pnpm test", cwd: "sub" },
        }),
      ],
      { autonomy: "supervised" },
    );
    const asked: Request[] = [];
    reader.answer = (item) => {
      asked.push(item);
      return { kind: "approval", decision: "allow_once" };
    };
    await reader.turn("Test");
    expect(asked).toMatchObject([{ command: "pnpm test", cwd: join(dir, "sub") }]);
    expect(answers()).toEqual([{ outcome: "selected", optionId: "proceed_once" }]);
  });

  it("does not start with settings that let tools skip CodeDen's approvals", async () => {
    const folder = join(dir, ".gemini", "antigravity-cli");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "settings.json"),
      JSON.stringify({ permissions: { allow: ["command(*)"] } }),
    );
    await expect(open([])).rejects.toMatchObject({ code: "unsafe_permissions" });
    expect(logged()).toEqual([]);
  });

  it("selects plan and denies edits even at Full, then applies a live read-only change", async () => {
    const { reader, session } = await open(
      [permission({ toolCallId: "edit", kind: "edit", rawInput: { path: "file" } })],
      { planMode: true, autonomy: "full" },
    );
    await reader.turn("Plan");
    await session.setAutonomy?.("read_only");
    await session.setPlanMode?.(false);
    await reader.turn("Look");
    expect(logged("session/set_mode").map((m) => m.params.modeId)).toEqual(["plan", "default"]);
    expect(answers().map((a) => (a as { optionId: string }).optionId)).toEqual([
      "cancel",
      "cancel",
    ]);
  });
});
