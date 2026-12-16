import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, RunnerRecord, SandboxRef, Session } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { findRunnerRecord } from "../src/events/runner-projection";
import { EventStore } from "../src/events/store";
import type { ExecutionBackend } from "../src/execution/backend";
import { type SandboxHub, SandboxService } from "../src/execution/sandboxes";
import {
  forkDeliversSignIn,
  hardenSignInDelivered,
} from "../src/harden/sandboxes/sign-in-delivered";
import {
  routeCloudPower,
  shareReattached,
  upstreamHubView,
  upstreamTarget,
} from "../src/harden/sandboxes/upstream-view";
import { removeTree } from "./support/remove-tree";

/**
 * The fork's cloud sandboxes (Vercel, Cloudflare, the fake one) stay on their own backends:
 * upstream's `SandboxService` treats every runner record that isn't Box's as Docker's (its
 * reattach after a restart and, from upstream 0.8, its `power`), so the fork's wrapper gives it a
 * hub view in which cloud runners are the fork's, and routes `power` for them to the fork.
 * These tests run upstream's own service, whichever version the tree has.
 */

const dirs: string[] = [];
const dbs: Database[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) removeTree(dir);
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "harden-routing-"));
  dirs.push(dir);
  const database = openDatabase(join(dir, "codeden.db"));
  dbs.push(database);
  const store = new EventStore(database.db);
  const register = (id: string, backend: string, sandboxRef: string) => {
    const runner = {
      id,
      backend,
      home: false,
      runnerId: `journal-${id}`,
      sandboxRef,
      projectId: "p1",
      sessionId: `s-${id}`,
      state: "connected",
      version: null,
      imageVersion: null,
      createdAt: new Date(0).toISOString(),
      lastSeenAt: null,
      lastError: null,
    } as RunnerRecord;
    store.append([{ type: "runner.registered", sessionId: null, payload: { runner } }]);
    return runner;
  };
  return { db: database.db, store, register };
}

/** A hub that records what upstream asks of it, with no runner linked. */
function recordingHub() {
  const calls: string[] = [];
  const hub: SandboxHub = {
    add: (spec) => {
      calls.push(`add ${spec.id}`);
      return {
        start: () => new Promise<void>(() => undefined),
        status: { state: "starting", runnerId: null },
      } as unknown as ReturnType<SandboxHub["add"]>;
    },
    remove: async (id, opts) => {
      calls.push(`remove ${id}${opts?.deleted ? " deleted" : ""}`);
    },
    client: () => undefined,
    forRunnerId: () => {
      throw new Error("not used");
    },
  };
  return { hub, calls };
}

/** A Docker backend for which every container is gone (`state` null). */
function goneDocker() {
  const asked: string[] = [];
  const docker = {
    id: "docker",
    state: async (ref: SandboxRef) => {
      asked.push(ref.container);
      return null;
    },
  } as unknown as ExecutionBackend;
  return { docker, asked };
}

describe("cloud sandboxes stay on their own backends", () => {
  it("upstream's reattach never looks a cloud sandbox up in Docker or deletes its runner", async () => {
    const { db, register } = setup();
    register("dock1", "docker", "codeden-dock1");
    register("vc1", "vercel-sandbox", "vercel-sandbox-1");
    register("cf1", "cloudflare-sandbox", "cf-sandbox-1");
    const { hub, calls } = recordingHub();
    const { docker, asked } = goneDocker();
    const upstream = new SandboxService({ db, hub: upstreamHubView(hub, db), docker, fake: false });

    await upstream.reattach();

    // Docker's own record is checked (and, its container gone, its runner deleted).
    expect(asked).toEqual(["codeden-dock1"]);
    expect(calls).toEqual(["remove dock1 deleted"]);
    // The cloud ones are untouched: not asked about, not linked, not deleted.
    expect(findRunnerRecord(db, "vc1")?.state).not.toBe("deleted");
    expect(findRunnerRecord(db, "cf1")?.state).not.toBe("deleted");
  });

  it("the hub view counts a cloud runner as linked and refuses to add one", () => {
    const { db, register } = setup();
    register("vc1", "vercel-sandbox", "vercel-sandbox-1");
    register("dock1", "docker", "codeden-dock1");
    const { hub } = recordingHub();
    const view = upstreamHubView(hub, db);
    expect(view.client("vc1")).toBeDefined();
    expect(view.client("vc1")?.status.state).toBe("disconnected");
    expect(view.client("dock1")).toBeUndefined();
    expect(view.client("unknown")).toBeUndefined();
    expect(() =>
      view.add({ id: "vc2", backend: "vercel-sandbox", dir: "/x", lockFile: "/x/l", launch: null }),
    ).toThrow(/cloud sandboxes/);
  });

  it("power for a cloud sandbox goes to the fork, Docker's to upstream", async () => {
    const seen: string[] = [];
    const records: Record<string, Partial<RunnerRecord>> = {
      vc: { id: "vc", backend: "vercel-sandbox" },
      dock: { id: "dock", backend: "docker" },
    };
    const service = {
      async power(session: Session, wake: boolean) {
        seen.push(`upstream ${session.id} ${wake}`);
      },
    };
    routeCloudPower(
      service,
      (session) => records[session.id] as RunnerRecord | undefined,
      async (session, record, wake) => {
        seen.push(`fork ${session.id} ${record.backend} ${wake}`);
      },
    );
    await service.power({ id: "vc" } as Session, true);
    await service.power({ id: "vc" } as Session, false);
    await service.power({ id: "dock" } as Session, false);
    await service.power({ id: "none" } as Session, true);
    expect(seen).toEqual([
      "fork vc vercel-sandbox true",
      "fork vc vercel-sandbox false",
      "upstream dock false",
      "upstream none true",
    ]);
  });

  it("does nothing to an upstream service without power()", () => {
    const service: Record<string, unknown> = {};
    routeCloudPower(
      service,
      () => undefined,
      async () => undefined,
    );
    expect(service.power).toBeUndefined();
  });
});

describe("what callers wait for after a restart", () => {
  const settled = (label: string) => Object.assign(Promise.resolve(), { label });

  /** Upstream before 0.8: `reattached` is a field its `reattach` assigns and returns. */
  class FieldUpstream {
    reattached: Promise<void> = Promise.resolve();
    reattach(): Promise<void> {
      this.reattached = settled("upstream");
      return this.reattached;
    }
  }
  /** Upstream from 0.8: `reattached` is a getter over its links. */
  class GetterUpstream {
    private readonly links = { reattached: settled("links") as Promise<void> };
    get reattached(): Promise<void> {
      return this.links.reattached;
    }
    reattach(): Promise<void> {
      this.links.reattached = settled("upstream");
      return this.links.reattached;
    }
  }

  for (const Upstream of [FieldUpstream, GetterUpstream]) {
    it(`answers upstream's, then the combined promise (${Upstream.name})`, async () => {
      const service = new Upstream();
      let combined: Promise<void> | undefined;
      shareReattached(service, () => combined);
      const label = () => (service.reattached as unknown as { label?: string }).label;
      expect(label()).toBe(Upstream === FieldUpstream ? undefined : "links");
      // The wrapper's reattach: upstream's first, then both together.
      const own = service.reattach();
      expect((own as unknown as { label: string }).label).toBe("upstream");
      expect(label()).toBe("upstream");
      combined = settled("combined");
      expect(label()).toBe("combined");
    });
  }

  it("the fork delivers the sign-in in cloud sandboxes, and in Docker for providers it knows", () => {
    expect(forkDeliversSignIn({ backend: "vercel-sandbox" }, "codex")).toBe(true);
    expect(forkDeliversSignIn({ backend: "fake-sandbox" }, "fake")).toBe(true);
    expect(forkDeliversSignIn({ backend: "docker" }, "fake-keyed")).toBe(true);
    expect(forkDeliversSignIn({ backend: "docker" }, "no-such-provider")).toBe(false);
    expect(forkDeliversSignIn({ backend: "upstash-box" }, "fake-keyed")).toBe(false);
    expect(forkDeliversSignIn(undefined, "fake-keyed")).toBe(false);
    // Upstream's launcher asks the fork's wrapper; anything else answers no.
    const session = { id: "s1", provider: "fake-keyed" } as Session;
    expect(hardenSignInDelivered({ hardenDeliversSignIn: () => true }, session)).toBe(true);
    expect(hardenSignInDelivered({ hardenDeliversSignIn: () => false }, session)).toBe(false);
    expect(hardenSignInDelivered({}, session)).toBe(false);
    expect(hardenSignInDelivered(undefined, session)).toBe(false);
  });

  it("upstream's target decides where a session goes, else its project's backend", () => {
    const project = { execution: { backend: "local" } } as Project;
    expect(upstreamTarget({}, project)).toBe("local");
    expect(upstreamTarget({}, null)).toBe("local");
    const remoteOnly = { target: (_: Project | null) => "docker" };
    expect(upstreamTarget(remoteOnly, project)).toBe("docker");
    expect(upstreamTarget(remoteOnly, null)).toBe("docker");
  });
});
