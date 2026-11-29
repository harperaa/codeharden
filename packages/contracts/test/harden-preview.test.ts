import { describe, expect, it } from "vitest";
import {
  DevPreviewState,
  HardenPreviewRunState,
  HardenPreviewStartCommand,
  HardenPreviewStarted,
  HardenPreviewStatusCommand,
  HardenPreviewStopCommand,
  RunnerCommand,
  RunnerCommandResults,
} from "../src";

/** Cloud sandboxes phase C5: the runner's preview commands and the preview's sandbox field. */

const RUN = "0123456789abcdef0123456789abcdef";
const start = {
  name: "harden.preview.start" as const,
  sessionId: "s1",
  run: RUN,
  cwd: "/home/runner/ws/clone",
  command: "pnpm dev --port {port}",
  prepareCommand: "pnpm install --frozen-lockfile",
  portVars: ["PORT", "API_PORT"],
  portCount: 2,
  portRange: { from: 43100, to: 43199 },
  avoid: [4317, 4417],
  urlFrom: "port" as const,
  urlPattern: null,
};

describe("harden.preview.* contracts", () => {
  it("round-trip, and are runner commands with results", () => {
    expect(HardenPreviewStartCommand.parse(start)).toEqual(start);
    const status = { name: "harden.preview.status" as const, sessionId: "s1", run: RUN, since: 4 };
    expect(HardenPreviewStatusCommand.parse(status)).toEqual(status);
    const stop = { name: "harden.preview.stop" as const, sessionId: "s1", run: RUN };
    expect(HardenPreviewStopCommand.parse(stop)).toEqual(stop);
    for (const command of [start, status, stop]) {
      expect(RunnerCommand.parse(command)).toEqual(command);
    }
    const answer = {
      run: RUN,
      known: true,
      status: "running" as const,
      url: "http://localhost:43100/",
      message: null,
      lines: ["ready"],
      next: 5,
      partial: null,
      gateIdleMs: null,
    };
    expect(HardenPreviewRunState.parse(answer)).toEqual(answer);
    expect(RunnerCommandResults["harden.preview.status"].parse(answer)).toEqual(answer);
    expect(HardenPreviewStarted.parse({ run: RUN, ports: [43100, 43101] }).ports).toHaveLength(2);
  });

  it("refuse what a confirmed setting couldn't be", () => {
    const bad = [
      { ...start, run: "short" },
      { ...start, portVars: ["NODE_OPTIONS"] },
      { ...start, portCount: 5 },
      { ...start, portRange: { from: 80, to: 90 } },
      { ...start, command: "" },
    ];
    for (const command of bad)
      expect(HardenPreviewStartCommand.safeParse(command).success).toBe(false);
    expect(HardenPreviewStarted.safeParse({ run: RUN, ports: [22] }).success).toBe(false);
    expect(HardenPreviewRunState.safeParse({ run: RUN, known: true }).success).toBe(false);
  });

  it("a preview's state reads without a sandbox (older answers) as on this computer", () => {
    const old = {
      key: "session:s1",
      kind: "session",
      projectId: "p1",
      sessionId: "s1",
      status: "off",
      enabled: false,
      url: null,
      ports: [],
      message: null,
      logTail: [],
      startedAt: null,
      configured: true,
      unavailable: null,
      remote: false,
      base: null,
    };
    expect(DevPreviewState.parse(old).sandbox ?? null).toBeNull();
    const there = DevPreviewState.parse({ ...old, sandbox: { label: "Docker" } });
    expect(DevPreviewState.parse(there)).toEqual(there);
  });
});
