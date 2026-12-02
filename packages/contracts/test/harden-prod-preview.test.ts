import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
  HARDEN_PROD_PREVIEW_MARKER,
  HardenPreviewSecretsRead,
  ProdPreviewCredentialsRecord,
  ProdPreviewInstance,
  ProdPreviewList,
  ProdPreviewPlan,
  ProdPreviewRepositoryConfirmed,
  ProdPreviewSettings,
  ProdPreviewState,
  SetProdPreviewProjectRequest,
  StartProdPreviewRequest,
  StopProdPreviewRequest,
} from "../src";

const state: ProdPreviewState = {
  sessionId: "s1",
  projectId: "p1",
  status: "building",
  steps: [
    {
      name: "install",
      command: "pnpm install --frozen-lockfile",
      status: "done",
      startedAt: "2026-12-01T10:00:00.000Z",
      endedAt: "2026-12-01T10:00:30.000Z",
      exitCode: 0,
    },
    {
      name: "build",
      command: "pnpm build",
      status: "running",
      startedAt: "2026-12-01T10:00:30.000Z",
      endedAt: null,
      exitCode: null,
    },
  ],
  homeMode: "copy",
  credentials: false,
  port: 43300,
  url: null,
  version: null,
  branch: "codeden/x",
  head: "a".repeat(40),
  startedAt: "2026-12-01T10:00:00.000Z",
  message: null,
  logTail: [],
  keptHome: null,
  offered: true,
  unavailable: null,
  remote: false,
};

describe("prod preview contracts", () => {
  it("round-trips a state, a list and a plan", () => {
    expect(ProdPreviewState.parse(JSON.parse(JSON.stringify(state)))).toEqual(state);
    const list = { previews: [state], max: 2, remote: false };
    expect(ProdPreviewList.parse(JSON.parse(JSON.stringify(list)))).toEqual(list);
    const option = { available: true, reason: null, notes: [] };
    const plan: ProdPreviewPlan = {
      sessionId: "s1",
      refusal: null,
      commands: [{ name: "build", command: "pnpm build" }],
      cwd: "/w",
      branch: "b",
      head: "a".repeat(40),
      defaultBranch: "harden",
      baseCommit: "e".repeat(40),
      baseFrom: "remote",
      baseRepository: "acme/app",
      originMismatch: false,
      repositoryChanged: true,
      projectId: "p1",
      firstRepository: "acme/old",
      changedFiles: 3,
      protectedChanged: [],
      port: 43300,
      home: "/h",
      migrations: "ahead",
      empty: option,
      copy: { available: false, reason: "older", notes: [] },
      kept: option,
      credentials: option,
    };
    expect(ProdPreviewPlan.parse(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
    // A plan from before the recorded repository: no base repository, origin taken as matching.
    const {
      baseRepository: _r,
      originMismatch: _o,
      repositoryChanged: _c,
      projectId: _p,
      firstRepository: _f,
      ...older
    } = plan;
    expect(ProdPreviewPlan.parse(older)).toMatchObject({
      baseRepository: null,
      originMismatch: false,
      repositoryChanged: false,
      projectId: null,
      firstRepository: null,
    });
    expect(ProdPreviewRepositoryConfirmed.parse({ confirmed: true })).toEqual({ confirmed: true });
    expect(ProdPreviewRepositoryConfirmed.safeParse({ confirmed: false }).success).toBe(false);
    // Off in this version: no copy of your setup, no credentials.
    expect(HARDEN_PROD_PREVIEW_COPY_AVAILABLE).toBe(false);
  });

  it("round-trips the preview's own projects and takes only a yes or no for one", () => {
    const instance = {
      preview: true,
      projects: [{ projectId: "p1", name: "One", automatic: false }],
      remote: false,
    };
    expect(ProdPreviewInstance.parse(JSON.parse(JSON.stringify(instance)))).toEqual(instance);
    expect(SetProdPreviewProjectRequest.parse({ automatic: true })).toEqual({ automatic: true });
    expect(SetProdPreviewProjectRequest.safeParse({ automatic: "yes" }).success).toBe(false);
    expect(SetProdPreviewProjectRequest.safeParse({}).success).toBe(false);
  });

  it("takes a start only with the confirmation and a full head", () => {
    const start = {
      confirm: true,
      homeMode: "empty",
      credentials: false,
      acknowledgeProtected: false,
      head: "b".repeat(40),
      baseCommit: "e".repeat(40),
    };
    expect(StartProdPreviewRequest.parse(start)).toEqual(start);
    expect(StartProdPreviewRequest.safeParse({ ...start, baseCommit: "main" }).success).toBe(false);
    expect(ProdPreviewSettings.parse({ credentialsOption: false })).toEqual({
      credentialsOption: false,
    });
    expect(StartProdPreviewRequest.safeParse({ ...start, confirm: false }).success).toBe(false);
    expect(StartProdPreviewRequest.safeParse({ ...start, head: "abc" }).success).toBe(false);
    expect(StopProdPreviewRequest.parse({ deleteHome: true })).toEqual({ deleteHome: true });
  });

  it("records a credentials start without anything secret", () => {
    const record = {
      event: "credentials_start",
      at: "2026-12-01T10:00:00.000Z",
      from: "this_computer",
      branch: "b",
      head: "c".repeat(40),
      changedFiles: 2,
      protectedAcknowledged: false,
    };
    expect(ProdPreviewCredentialsRecord.parse(record)).toEqual(record);
    expect(ProdPreviewCredentialsRecord.safeParse({ ...record, from: "phone" }).success).toBe(
      false,
    );
  });

  it("names a home to read from only as default or a mark", () => {
    expect(HardenPreviewSecretsRead.safeParse("read:default").success).toBe(true);
    expect(HardenPreviewSecretsRead.safeParse("read:0123456789ab").success).toBe(true);
    expect(HardenPreviewSecretsRead.safeParse("read:../x").success).toBe(false);
  });

  it("keeps the marker text the service looks for in this file", () => {
    const text = readFileSync(join(import.meta.dirname, "../src/harden-prod-preview.ts"), "utf8");
    expect(text).toContain(HARDEN_PROD_PREVIEW_MARKER);
  });
});
