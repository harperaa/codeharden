import { describe, expect, it } from "vitest";
import {
  HARDEN_HANDOFF_CHANGES_MAX,
  HardenHandoffChanges,
  HardenHandoffOptions,
  HardenHandoffResult,
  HardenHandoffsFile,
  hardenWipMessage,
  ListHardenHandoffChanges,
  RunnerCommand,
  RunnerCommandResults,
  StartHardenHandoff,
} from "../src";

/** Phase C10: the handoff's API shapes and its file round-trip (and the final review's). */

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const FP = "a".repeat(64);
const link = {
  sessionId: B,
  title: "Fix login (on Vercel Sandbox)",
  backend: "vercel-sandbox" as const,
  label: "Vercel Sandbox",
  at: "2026-11-29T10:00:00.000Z",
};

describe("handoff contracts", () => {
  it("a start refuses uncommitted work unless told to commit it", () => {
    expect(StartHardenHandoff.parse({ to: "local" })).toEqual({
      to: "local",
      uncommitted: "refuse",
      paths: [],
      includeCredentials: [],
    });
    expect(StartHardenHandoff.parse({ to: "docker", uncommitted: "commit" }).uncommitted).toBe(
      "commit",
    );
    expect(StartHardenHandoff.safeParse({ to: "elsewhere" }).success).toBe(false);
    expect(StartHardenHandoff.safeParse({ to: "local", uncommitted: "drop" }).success).toBe(false);
  });

  it("a confirmed commit carries its listing's fingerprint, its paths and each ticked credential file", () => {
    const req = {
      to: "local",
      uncommitted: "commit",
      fingerprint: FP,
      paths: ["app.txt", ".env"],
      includeCredentials: [".env"],
    };
    expect(StartHardenHandoff.parse(req)).toEqual(req);
    expect(StartHardenHandoff.safeParse({ ...req, fingerprint: "nope" }).success).toBe(false);
    expect(StartHardenHandoff.safeParse({ ...req, paths: [""] }).success).toBe(false);
    const many = Array.from({ length: HARDEN_HANDOFF_CHANGES_MAX + 1 }, (_, i) => `f${i}`);
    expect(StartHardenHandoff.safeParse({ ...req, paths: many }).success).toBe(false);
    expect(ListHardenHandoffChanges.parse({ to: "docker" })).toEqual({ to: "docker" });
  });

  it("a listing round-trips, and the runner's two commands are in upstream's union", () => {
    const listing = {
      files: [
        { path: "app.txt", from: null, kind: "modified", credential: false },
        { path: ".env", from: null, kind: "untracked", credential: true },
        { path: "READ.md", from: "README.md", kind: "renamed", credential: false },
      ],
      truncated: false,
      fingerprint: FP,
      woke: true,
    };
    expect(HardenHandoffChanges.parse(listing)).toEqual(listing);
    expect(
      HardenHandoffChanges.safeParse({ ...listing, files: [{ ...listing.files[0], kind: "x" }] })
        .success,
    ).toBe(false);
    const wip = {
      name: "harden.git.wip",
      cwd: "/w",
      message: "wip: x",
      paths: ["app.txt"],
      fingerprint: FP,
    };
    expect(RunnerCommand.parse(wip)).toEqual(wip);
    expect(RunnerCommand.safeParse({ ...wip, paths: [] }).success).toBe(false);
    expect(RunnerCommand.parse({ name: "harden.git.changes", cwd: "/w" })).toEqual({
      name: "harden.git.changes",
      cwd: "/w",
    });
    const listed = {
      files: [{ path: "app.txt", from: null, kind: "modified" }],
      truncated: false,
      fingerprint: FP,
    };
    expect(RunnerCommandResults["harden.git.changes"].parse(listed)).toEqual(listed);
    expect(RunnerCommandResults["harden.git.wip"].parse({ commit: null })).toEqual({
      commit: null,
    });
  });

  it("options, results and the file round-trip", () => {
    const options = {
      sessionId: A,
      blocked: null,
      turnRunning: false,
      inFlight: false,
      branch: "codeden/fix-login",
      from: { backend: "vercel-sandbox", label: "Vercel Sandbox", stopped: true },
      targets: [{ backend: "local", label: "This computer", available: true, reason: null }],
      continuedAs: link,
      continuedFrom: null,
    };
    expect(HardenHandoffOptions.parse(options)).toEqual(options);
    // From before the final review: no `from`.
    const { from: _from, ...older } = options;
    expect(HardenHandoffOptions.parse(older).from).toBeNull();
    const result = {
      status: "started",
      from: A,
      to: link,
      branch: "codeden/fix-login",
      commit: "abc123",
      wipCommitted: true,
      leftOut: 2,
    };
    expect(HardenHandoffResult.parse(result)).toEqual(result);
    const file = {
      version: 1,
      handoffs: [
        {
          from: A,
          to: B,
          fromBackend: "local",
          toBackend: "vercel-sandbox",
          at: link.at,
          done: true,
        },
      ],
      starting: [
        {
          from: B,
          fromBackend: "vercel-sandbox",
          toBackend: "local",
          title: "Fix login (on this computer)",
          at: link.at,
        },
      ],
    };
    expect(HardenHandoffsFile.parse(file)).toEqual(file);
    // A file from before the final review has no `starting`.
    expect(HardenHandoffsFile.parse({ version: 1, handoffs: file.handoffs }).starting).toEqual([]);
    expect(hardenWipMessage("Docker")).toMatch(/^wip: /);
  });
});
