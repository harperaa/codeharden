import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ProviderSession, providerInfo } from "../src/adapter";
import { OpenCodeAdapter } from "../src/opencode/adapter";
import { hardenUsesProjectConfig } from "../src/opencode/harden-project-config";
import { readProjectConfig, substituteEnv } from "../src/opencode/project-config";
import { openCodeServerEnv } from "../src/opencode/server";

// Every read of a project's config and every `{env:…}` fill-in is counted.
vi.mock("../src/opencode/project-config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/opencode/project-config")>();
  return {
    ...actual,
    readProjectConfig: vi.fn(actual.readProjectConfig),
    substituteEnv: vi.fn(actual.substituteEnv),
  };
});

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

/** A project config with a provider of its own and an `{env:…}` value. */
const PROJECT_CONFIG = {
  provider: {
    "project-only": {
      name: "Project only",
      options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "{env:HARDEN_TEST_KEY}" },
      models: { Worker: { name: "Worker" } },
    },
  },
  mcp: { servers: { local: { type: "local", command: ["project-command"] } } },
};

let root: string;
let project: string;
let worktree: string;
const sessions: ProviderSession[] = [];

type Start = { kind: string; config?: Record<string, unknown>; cwd?: string };
const starts = (): Start[] => {
  const file = join(root, "requests.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Start)
    .filter((entry) => entry.kind === "start");
};

const catalog = { pollMs: 10, settlePolls: 2 };
const adapter = () =>
  new OpenCodeAdapter({ executable: fakeOpenCode, noGuardPlugin: true, catalog });

function options(): SessionOptions {
  return {
    sessionId: "s1",
    role: "agent",
    cwd: worktree,
    projectDir: project,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codeharden-oc-project-"));
  project = join(root, "project");
  worktree = join(root, "worktree");
  mkdirSync(join(project, ".opencode"), { recursive: true });
  mkdirSync(worktree);
  for (const file of ["opencode.json", "opencode.jsonc", ".opencode/opencode.json"]) {
    writeFileSync(join(project, file), JSON.stringify(PROJECT_CONFIG));
  }
  process.env.FAKE_OPENCODE_LOG = join(root, "requests.log");
  process.env.FAKE_OPENCODE_STATE = join(root, "state.json");
  vi.mocked(readProjectConfig).mockClear();
  vi.mocked(substituteEnv).mockClear();
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_OPENCODE_LOG;
  delete process.env.FAKE_OPENCODE_STATE;
  rmSync(root, { recursive: true, force: true });
});

describe("a project's own OpenCode config is not used in this fork", () => {
  it("is off in the product", () => {
    expect(hardenUsesProjectConfig()).toBe(false);
  });

  it("reports projectModels off, so the server and the web app never ask for a project's list", () => {
    const a = adapter();
    expect(a.capabilities().projectModels).toBe(false);
    // What the runner's handshake sends to the server, and the server to the web app.
    expect(providerInfo(a).capabilities.projectModels).toBe(false);
    // The rest of the capabilities are upstream's.
    expect(a.capabilities()).toMatchObject({ resume: true, steer: true, compact: true });
  });

  it("answers a project's list with the usual one, without reading the project", async () => {
    const a = adapter();
    await a.refreshModels();
    const global = a.models();
    expect(global.length).toBeGreaterThan(0);
    const before = starts().length;
    const list = await a.projectModels(project);
    expect(list).toEqual({ models: global, warnings: [] });
    expect(list.models.map((m) => m.id)).not.toContain("project-only/Worker");
    expect(await a.projectModels(project, { refresh: true })).toEqual({
      models: global,
      warnings: [],
    });
    // No second `opencode serve`, no read of the project's files.
    expect(starts().length).toBe(before);
    expect(readProjectConfig).not.toHaveBeenCalled();
    expect(substituteEnv).not.toHaveBeenCalled();
  });

  it("lists models as before: from the temp folder, with no project config", async () => {
    const a = adapter();
    await a.refreshModels();
    const [probe] = starts();
    expect(probe?.cwd).toBe(tmpdir());
    expect(probe?.config?.provider).toBeUndefined();
    expect(JSON.stringify(probe?.config ?? {})).not.toContain("project-command");
    expect(readProjectConfig).not.toHaveBeenCalled();
  });

  it("gives a session's opencode serve no project config", async () => {
    const session = await adapter().openSession(options());
    sessions.push(session);
    const [start] = starts();
    expect(start?.cwd).toBe(worktree);
    expect(start?.config?.provider).toBeUndefined();
    expect(JSON.stringify(start?.config ?? {})).not.toContain("project-command");
    expect(readProjectConfig).not.toHaveBeenCalled();
    expect(substituteEnv).not.toHaveBeenCalled();
  });

  it("never fills in a project config's {env:} values for the server", () => {
    const config = { plugins: ["guard"] };
    const base = { PATH: "/bin", HARDEN_TEST_KEY: "key-1" };
    const withProject = openCodeServerEnv(base, undefined, "pw", config, PROJECT_CONFIG);
    const without = openCodeServerEnv(base, undefined, "pw", config);
    expect(withProject.OPENCODE_CONFIG_CONTENT).toBe(without.OPENCODE_CONFIG_CONTENT);
    expect(withProject.OPENCODE_CONFIG_CONTENT).not.toContain("key-1");
    expect(substituteEnv).not.toHaveBeenCalled();
  });

  it("is switched on by nothing in the product", () => {
    const src = join(import.meta.dirname, "..", "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.[cm]?tsx?$/.test(f),
    );
    expect(files.length).toBeGreaterThan(100);
    const naming = files.filter((f) =>
      readFileSync(join(src, f), "utf8").includes("useOpenCodeProjectConfigInTests"),
    );
    expect(naming.map((f) => f.replaceAll("\\", "/"))).toEqual([
      "opencode/harden-project-config.ts",
    ]);
  });
});
