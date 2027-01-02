import { readFileSync } from "node:fs";
import {
  messageFrom,
  type QueueSender,
  type Session,
  Settings,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messagePm } from "../src/mcp/tools/orchestrator/messaging";
import { messageSession, startSession } from "../src/mcp/tools/pm/sessions";
import type { AppServices } from "../src/services/container";
import {
  type OrchestrationDeps,
  OrchestrationService,
} from "../src/services/orchestration/orchestration-service";
import type { InputDecorator } from "../src/services/sessions/input-decorator";
import type { SessionService } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
let orchestration: OrchestrationService;
let decorate: InputDecorator;
const sent: Array<{ sessionId: string; input: UserInput; from: string }> = [];

beforeEach(() => {
  env = createGithubEnv();
  sent.length = 0;
  role("orc", "orchestrator", null);
  role("pm1", "pm", env.githubProject.id);
  decorate = (_session, input) => ({ input });
  orchestration = new OrchestrationService({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions: {
      setInputDecorator: (fn: InputDecorator) => {
        decorate = fn;
      },
      send: async (sessionId: string, req: { input: UserInput }, from: QueueSender = "user") => {
        const turn = decorate(env.repo.get(sessionId), req.input, from);
        sent.push({ sessionId, input: turn.input, from });
        turn.delivered?.();
        return { status: "sent" };
      },
      isDelivering: () => false,
    } as unknown as SessionService,
    projects: {
      get: (id: string) => {
        if (id !== env.githubProject.id) throw new Error(`No project ${id}`);
        return env.githubProject;
      },
      list: () => [env.githubProject, env.localProject],
    } as unknown as OrchestrationDeps["projects"],
    inbox: env.inbox,
    settings: { get: () => Settings.parse({}) },
    runner: { isConnected: () => true, providers: () => [] },
    artifacts: env.artifacts,
    home: env.dir,
    options: { wake: { maxWakes: 1, debounceMs: 5, maxWaitMs: 20 } },
  });
  orchestration.start();
});

afterEach(async () => {
  orchestration.stop();
  await env.close();
});

function role(id: string, name: Session["role"], projectId: string | null) {
  env.repo.create(
    {
      ...sampleSession,
      id,
      role: name,
      projectId,
      status: "idle",
      cwd: env.dir,
    },
    {
      workspaceMode: "repo_root",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    },
  );
}

const save = (sessionId: string, name: string, text: string, projectId: string | null) =>
  env.artifacts.save({
    bytes: Buffer.from(text),
    name,
    mediaType: "text/plain",
    kind: "file",
    projectId,
    sessionId,
    fileName: name,
  });

describe("orchestrator message_pm with artifact ids", () => {
  it("attaches the orchestrator's file and refuses another session's", async () => {
    const mine = save("orc", "from-orch.txt", "orch-bytes", null);
    await orchestration.messagePm(
      env.githubProject.id,
      "see the file",
      { caller: "ui", sessionId: "orc" },
      [mine.id],
    );
    const attachments = sent[0]?.input.attachments ?? [];
    const file = attachments[0];
    if (file?.type !== "file" || file.source?.type !== "artifact") {
      throw new Error("expected the orchestrator's artifact on the PM message");
    }
    expect(file.source.artifactId).toBe(mine.id);

    const agent = save("agent1", "other.txt", "no", env.githubProject.id);
    await expect(
      orchestration.messagePm(env.githubProject.id, "nope", { caller: "ui", sessionId: "orc" }, [
        agent.id,
      ]),
    ).rejects.toThrow(/belongs to another session/);
  });

  it("keeps a held message's copies on the PM until the next wake", async () => {
    const mine = save("orc", "held.txt", "held-bytes", null);
    const origin = { caller: "mcp" as const, sessionId: "orc" };
    const first = await orchestration.messagePm(env.githubProject.id, "one", origin, [mine.id]);
    expect(first).toMatchObject({ status: "sent" });
    const held = await orchestration.messagePm(env.githubProject.id, "two", origin, [mine.id]);
    expect(held).toMatchObject({ status: "held" });
    const copies = env.artifacts.list({ sessionId: "pm1" });
    expect(copies.some((a) => a.name === "held.txt")).toBe(true);
    const copy = copies.find((a) => a.name === "held.txt");
    if (!copy) throw new Error("missing PM copy");
    expect(readFileSync(env.artifacts.filePath(copy), "utf8")).toBe("held-bytes");

    await orchestration.sendToRole(
      "pm",
      env.githubProject.id,
      { text: "wake", attachments: [] },
      "queue",
      "user",
    );
    const wake = sent.at(-1);
    const attached = wake?.input.attachments.find(
      (a) => a.type === "file" && a.source?.type === "artifact" && a.source.artifactId === copy.id,
    );
    expect(attached).toBeDefined();
  });
});

describe("PM and orchestrator tools pass artifact ids", () => {
  it("puts the caller's artifacts on start_session and message_session", async () => {
    const mine = save("pm1", "brief.txt", "brief", env.githubProject.id);
    let started: UserInput | undefined;
    const services = {
      projects: { get: () => env.githubProject },
      artifacts: env.artifacts,
      paths: { home: env.dir },
      sessions: {
        start: async (req: { input?: UserInput }) => {
          started = req.input;
          return { status: "started", sessionId: "agent-new" };
        },
        send: async (_id: string, req: { input: UserInput }) => {
          started = req.input;
          return { status: "queued" };
        },
      },
      sessionRepo: env.repo,
    } as unknown as AppServices;

    await startSession.handler(
      {
        prompt: "look",
        purpose: "Look",
        workKey: "request:look",
        provider: "fake",
        artifactIds: [mine.id],
      },
      { services, projectId: env.githubProject.id, sessionId: "pm1", caller: "mcp" } as never,
    );
    const startFile = started?.attachments[0];
    if (startFile?.type !== "file" || startFile.source?.type !== "artifact") {
      throw new Error("start_session did not attach the PM artifact");
    }
    expect(startFile.source.artifactId).toBe(mine.id);

    const agent = {
      ...sampleSession,
      id: "agent-1",
      projectId: env.githubProject.id,
      role: "agent" as const,
      status: "idle" as const,
    };
    env.repo.create(agent, {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    });
    await messageSession.handler(
      { sessionId: "agent-1", text: "follow up", artifactIds: [mine.id] },
      { services, projectId: env.githubProject.id, sessionId: "pm1" } as never,
    );
    expect(started?.attachments[0]).toMatchObject({
      type: "file",
      source: { type: "artifact", artifactId: mine.id },
    });
    expect(started?.text).toBe(messageFrom("pm", "follow up").text);
  });

  it("refuses message_pm with a file the orchestrator does not own", async () => {
    const theirs = save("pm1", "pm-only.txt", "no", env.githubProject.id);
    const services = {
      projects: { get: () => env.githubProject },
      artifacts: env.artifacts,
      paths: { home: env.dir },
      orchestration,
    } as unknown as AppServices;
    await expect(
      messagePm.handler(
        { projectId: env.githubProject.id, text: "see", artifactIds: [theirs.id] },
        { services, caller: "mcp", sessionId: "orc" } as never,
      ),
    ).rejects.toThrow(/belongs to another session/);
  });
});
