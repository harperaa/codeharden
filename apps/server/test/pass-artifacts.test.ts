import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ProviderInfo,
  type Session,
  Settings,
  StartSessionRequest,
  type StartSessionRequestInit,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { ArtifactService } from "../src/services/artifacts";
import { InboxService } from "../src/services/inbox-service";
import {
  attachmentsFromCaller,
  copyPassedArtifacts,
  withAttachmentIdNote,
} from "../src/services/pass-artifacts";
import { Outbox } from "../src/services/sessions/outbox";
import { SessionRepo } from "../src/services/sessions/repo";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const PROJECT = "p1";

const fake = {
  id: "fake",
  name: "Fake",
  ready: true,
  models: [],
  capabilities: {
    resume: true,
    steer: true,
    interrupt: true,
    approvals: true,
    userQuestions: true,
    subagents: false,
    rollback: false,
    fork: false,
    images: true,
    planMode: false,
    reasoningEffort: false,
    mcp: true,
    skills: false,
  },
} as unknown as ProviderInfo;

let dir: string;
let database: Database;
let store: EventStore;
let repo: SessionRepo;
let artifacts: ArtifactService;
let outbox: Outbox;
let sessions: SessionService;
let launch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-pass-art-"));
  database = openDatabase(":memory:");
  store = new EventStore(database.db);
  repo = new SessionRepo(database.db, store);
  artifacts = new ArtifactService(database.db, store, join(dir, "artifacts"));
  outbox = new Outbox(database.db, store);
  launch = vi.fn(async () => {});
  sessions = new SessionService({
    repo,
    projects: {
      get: () => ({
        id: PROJECT,
        path: dir,
        defaultProvider: null,
        archivedAt: null,
        isGitRepo: false,
      }),
    },
    runner: {
      providers: () => [fake],
      isConnected: () => true,
      request: vi.fn(async () => ({})),
    },
    settings: { get: () => Settings.parse({}) },
    launcher: { launch },
    inbox: new InboxService(database.db, store, () => async () => undefined),
    outbox,
    artifacts,
    home: dir,
    store,
    tokens: { revokeSession: () => {} },
  } as unknown as SessionServiceDeps);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const save = (sessionId: string, name: string, text: string) =>
  artifacts.save({
    bytes: Buffer.from(text),
    name,
    mediaType: "text/plain",
    kind: "file",
    projectId: PROJECT,
    sessionId,
    fileName: name,
  });

const fileOf = (input: UserInput, i = 0) => {
  const a = input.attachments[i];
  if (a?.type !== "file") throw new Error("not a file attachment");
  return a;
};

function role(id: string, name: Session["role"], projectId: string | null = PROJECT) {
  repo.create(
    {
      ...sampleSession,
      id,
      role: name,
      projectId,
      status: "idle",
      cwd: dir,
    },
    {
      workspaceMode: "repo_root",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    },
  );
}

const startAsPm = (over: Partial<StartSessionRequestInit> = {}) =>
  StartSessionRequest.parse({
    projectId: PROJECT,
    provider: "fake",
    workKey: "request:look-at-log",
    purpose: "Look at the log",
    startedBy: { kind: "pm", id: "pm1" },
    parentSessionId: "pm1",
    input: { text: "read it", from: "pm", attachments: [] },
    ...over,
  });

async function startedInput(sessionId: string): Promise<UserInput> {
  await sessions.launching.get(sessionId);
  const call = launch.mock.calls.find((c) => c[0] === sessionId);
  const input = call?.[1]?.input as UserInput | undefined;
  if (!input) throw new Error(`no launch input for ${sessionId}`);
  return input;
}

describe("passing chat artifacts between sessions", () => {
  it("copies a caller-owned file and refuses another session's or a missing id", () => {
    role("pm1", "pm");
    role("other", "agent");
    const mine = save("pm1", "notes.txt", "hello");
    const theirs = save("other", "secret-log.txt", "nope");

    const attachments = attachmentsFromCaller(artifacts, "pm1", [mine.id], dir);
    expect(attachments).toHaveLength(1);
    expect(fileOf({ text: "", attachments }).source).toEqual({
      type: "artifact",
      artifactId: mine.id,
    });

    const copied = copyPassedArtifacts(
      artifacts,
      { text: "see", attachments },
      "pm1",
      { id: "agent1", projectId: PROJECT },
      dir,
    );
    const copiedSource = fileOf(copied).source;
    const copyId = copiedSource?.type === "artifact" ? copiedSource.artifactId : "";
    expect(copyId).not.toBe(mine.id);
    expect(artifacts.get(copyId).sessionId).toBe("agent1");
    expect(readFileSync(artifacts.filePath(artifacts.get(copyId)), "utf8")).toBe("hello");
    expect(readFileSync(artifacts.filePath(mine), "utf8")).toBe("hello");

    expect(() => attachmentsFromCaller(artifacts, "pm1", [theirs.id], dir)).toThrow(
      /belongs to another session/,
    );
    expect(() => attachmentsFromCaller(artifacts, "pm1", ["missing"], dir)).toThrow(
      /No artifact missing/,
    );
  });

  it("refuses a secrets file", () => {
    role("pm1", "pm");
    const secret = save("pm1", ".env", "TOKEN=1");
    expect(() => attachmentsFromCaller(artifacts, "pm1", [secret.id], dir)).toThrow(/secrets file/);
  });

  it("names attachment ids so a PM can pass the files on", () => {
    const noted = withAttachmentIdNote({
      text: "look",
      attachments: [
        {
          type: "file",
          path: "shot.png",
          name: "shot.png",
          source: { type: "artifact", artifactId: "art1" },
        },
      ],
    });
    expect(noted.text).toContain("art1 shot.png (file)");
  });
});

describe("a PM start or message with artifact ids", () => {
  it("delivers a manager-owned artifact as the agent's own copy", async () => {
    role("pm1", "pm");
    const mine = save("pm1", "notes.txt", "from-pm");
    const attachments = attachmentsFromCaller(artifacts, "pm1", [mine.id], dir);
    const result = await sessions.start(
      startAsPm({ input: { text: "read it", from: "pm", attachments } }),
    );
    if (result.status !== "started") throw new Error(result.status);
    const input = await startedInput(result.sessionId);
    const file = fileOf(input);
    expect(file.path).toContain(result.sessionId);
    expect(readFileSync(file.path, "utf8")).toBe("from-pm");
    expect(artifacts.list({ sessionId: result.sessionId }).map((a) => a.name)).toContain(
      "notes.txt",
    );
    expect(() =>
      artifacts.resolveAttachments(
        {
          text: "x",
          attachments: [
            {
              type: "file",
              path: "notes.txt",
              source: { type: "artifact", artifactId: mine.id },
            },
          ],
        },
        { sessionId: result.sessionId, projectId: PROJECT },
      ),
    ).toThrow(/No artifact/);
  });

  it("refuses a start that names another session's artifact", async () => {
    role("pm1", "pm");
    role("other", "agent");
    const theirs = save("other", "theirs.txt", "no");
    await expect(
      sessions.start(
        startAsPm({
          input: {
            text: "read it",
            from: "pm",
            attachments: [
              {
                type: "file",
                path: "theirs.txt",
                source: { type: "artifact", artifactId: theirs.id },
              },
            ],
          },
        }),
      ),
    ).rejects.toThrow(/belongs to another session/);
  });

  it("copies onto a follow-up message and a join, and leaves a text-only start unchanged", async () => {
    role("pm1", "pm");
    const mine = save("pm1", "follow.txt", "later");
    const attachments = attachmentsFromCaller(artifacts, "pm1", [mine.id], dir);

    const first = await sessions.start(startAsPm({ input: { text: "go", from: "pm" } }));
    if (first.status !== "started") throw new Error(first.status);
    await sessions.launching.get(first.sessionId);
    expect(launch.mock.calls[0]?.[1]?.input?.attachments ?? []).toEqual([]);

    await sessions.send(
      first.sessionId,
      { input: { text: "see this", from: "pm", attachments }, whenBusy: "queue" },
      "pm",
    );
    const queued = outbox.list(first.sessionId)[0];
    const stored = queued?.input.attachments[0];
    if (stored?.type !== "file" || stored.source?.type !== "artifact") {
      throw new Error("expected a copied file on the queued message");
    }
    expect(stored.source.artifactId).not.toBe(mine.id);
    expect(artifacts.get(stored.source.artifactId).sessionId).toBe(first.sessionId);
    expect(readFileSync(artifacts.filePath(artifacts.get(stored.source.artifactId)), "utf8")).toBe(
      "later",
    );

    repo.update(first.sessionId, (s) => ({ ...s, status: "running" }));
    const joined = await sessions.start(
      startAsPm({
        workKey: "request:look-at-log",
        conflict: { resolution: "join", sessionId: first.sessionId },
        input: { text: "also this", from: "pm", attachments },
      }),
    );
    expect(joined).toEqual({ status: "joined", sessionId: first.sessionId });
    const copies = artifacts.list({ sessionId: first.sessionId });
    expect(copies.length).toBeGreaterThanOrEqual(2);
  });

  it("lists ids on a message to the PM and does not copy on a user start", async () => {
    role("pm1", "pm");
    const mine = save("pm1", "owner.txt", "from-owner");
    const delivered: UserInput[] = [];
    sessions = new SessionService({
      repo,
      projects: {
        get: () => ({
          id: PROJECT,
          path: dir,
          defaultProvider: null,
          archivedAt: null,
          isGitRepo: false,
        }),
      },
      runner: {
        providers: () => [fake],
        isConnected: () => true,
        request: vi.fn(async (command: { name: string; input?: UserInput }) => {
          if (command.input) delivered.push(command.input);
          return {};
        }),
      },
      settings: { get: () => Settings.parse({}) },
      launcher: { launch },
      inbox: new InboxService(database.db, store, () => async () => undefined),
      outbox,
      artifacts,
      home: dir,
      store,
      tokens: { revokeSession: () => {} },
    } as unknown as SessionServiceDeps);

    await sessions.send("pm1", {
      input: {
        text: "here is the file",
        attachments: attachmentsFromCaller(artifacts, "pm1", [mine.id], dir),
      },
      whenBusy: "queue",
    });
    expect(delivered[0]?.text).toContain(mine.id);

    await expect(
      sessions.start(
        StartSessionRequest.parse({
          projectId: PROJECT,
          provider: "fake",
          workKey: "request:user-file",
          purpose: "User file",
          input: {
            text: "mine",
            attachments: [
              {
                type: "file",
                path: "owner.txt",
                source: { type: "artifact", artifactId: mine.id },
              },
            ],
          },
        }),
      ),
    ).rejects.toThrow(/No artifact/);
  });

  it("copies an orchestrator message onto the PM, and copies on steer, wait, and not on skip", async () => {
    role("orc", "orchestrator", null);
    role("pm1", "pm");
    const mine = save("orc", "from-orch.txt", "orch-bytes");
    const delivered: Array<{ name: string; input?: UserInput }> = [];
    sessions = new SessionService({
      repo,
      projects: {
        get: () => ({
          id: PROJECT,
          path: dir,
          defaultProvider: null,
          archivedAt: null,
          isGitRepo: false,
        }),
      },
      runner: {
        providers: () => [fake],
        isConnected: () => true,
        request: vi.fn(async (command: { name: string; input?: UserInput }) => {
          delivered.push(command);
          return {};
        }),
      },
      settings: { get: () => Settings.parse({}) },
      launcher: { launch },
      inbox: new InboxService(database.db, store, () => async () => undefined),
      outbox,
      artifacts,
      home: dir,
      store,
      tokens: { revokeSession: () => {} },
    } as unknown as SessionServiceDeps);

    await sessions.send(
      "pm1",
      {
        input: {
          text: "see this",
          from: "orchestrator",
          attachments: attachmentsFromCaller(artifacts, "orc", [mine.id], dir),
        },
        whenBusy: "queue",
      },
      "orchestrator",
    );
    const pmFile = delivered[0]?.input ? fileOf(delivered[0].input) : undefined;
    if (!pmFile) throw new Error("PM did not receive the orchestrator file");
    expect(pmFile.path).toContain("pm1");
    expect(readFileSync(pmFile.path, "utf8")).toBe("orch-bytes");
    expect(delivered[0]?.input?.text).toContain(
      artifacts.list({ sessionId: "pm1" }).find((a) => a.name === "from-orch.txt")?.id ?? "",
    );

    const first = await sessions.start(startAsPm({ input: { text: "go", from: "pm" } }));
    if (first.status !== "started") throw new Error(first.status);
    await sessions.launching.get(first.sessionId);
    repo.update(first.sessionId, (s) => ({ ...s, status: "running" }));
    const follow = save("pm1", "steer.txt", "steer-bytes");
    await sessions.send(
      first.sessionId,
      {
        input: {
          text: "steer this",
          from: "pm",
          attachments: attachmentsFromCaller(artifacts, "pm1", [follow.id], dir),
        },
        whenBusy: "steer",
      },
      "pm",
    );
    const steered = delivered.find((c) => c.name === "session.steer")?.input;
    if (!steered) throw new Error("expected a steer");
    expect(readFileSync(fileOf(steered).path, "utf8")).toBe("steer-bytes");

    const beforeSkip = artifacts.list().length;
    const skipped = await sessions.start(
      startAsPm({
        conflict: { resolution: "skip" },
        input: {
          text: "same work",
          from: "pm",
          attachments: attachmentsFromCaller(artifacts, "pm1", [follow.id], dir),
        },
      }),
    );
    expect(skipped).toEqual({ status: "skipped" });
    expect(artifacts.list().length).toBe(beforeSkip);

    const waited = await sessions.start(
      startAsPm({
        workKey: "request:look-at-log",
        conflict: { resolution: "wait" },
        input: {
          text: "wait then read",
          from: "pm",
          attachments: attachmentsFromCaller(artifacts, "pm1", [follow.id], dir),
        },
      }),
    );
    if (waited.status !== "queued") throw new Error(waited.status);
    const pending = repo.find(waited.sessionId)?.startMeta?.pending?.input;
    const stored = pending?.attachments[0];
    if (stored?.type !== "file" || stored.source?.type !== "artifact") {
      throw new Error("queued start did not keep a copied file");
    }
    expect(artifacts.get(stored.source.artifactId).sessionId).toBe(waited.sessionId);
    expect(readFileSync(artifacts.filePath(artifacts.get(stored.source.artifactId)), "utf8")).toBe(
      "steer-bytes",
    );
  });
});
