import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackendStatus } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import type { ExecutionBackend } from "../src/execution/backend";
import type { SandboxHub } from "../src/execution/sandboxes";
import { hardenSandboxes } from "../src/harden/sandboxes/wrapper";
import { MemorySecretStore } from "../src/services/secrets";
import { removeTree } from "./support/remove-tree";

/**
 * CodeHarden doesn't offer upstream's Box backend (upstream 0.8 and later): the server builds
 * it, the fork's wrapper takes it and never hands it to upstream's sandbox service, so no Box
 * status is listed and nothing asks it anything. Before the sync there is no Box at all and the
 * test holds trivially.
 */

const dirs: string[] = [];
const dbs: Database[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) removeTree(dir);
});

function backend(id: string, asked: string[]): ExecutionBackend {
  const status: BackendStatus = {
    backend: id as BackendStatus["backend"],
    available: true,
    code: "ok",
    version: "1",
    reason: null,
    fix: null,
  };
  return new Proxy({ id } as unknown as ExecutionBackend, {
    get(_target, prop) {
      if (prop === "id") return id;
      if (prop === "then") return undefined;
      return async () => {
        asked.push(`${id}.${String(prop)}`);
        return prop === "detect" ? status : prop === "list" ? [] : null;
      };
    },
  });
}

describe("Box backend is off in CodeHarden", () => {
  it("upstream's service never gets the Box backend", async () => {
    const dir = mkdtempSync(join(tmpdir(), "harden-box-off-"));
    dirs.push(dir);
    const database = openDatabase(join(dir, "codeden.db"));
    dbs.push(database);
    const hub: SandboxHub = {
      add: () => {
        throw new Error("not used");
      },
      remove: async () => undefined,
      client: () => undefined,
      forRunnerId: () => {
        throw new Error("not used");
      },
    };
    const asked: string[] = [];
    const sandboxes = hardenSandboxes({
      hardenHome: dir,
      hardenSecrets: new MemorySecretStore(),
      db: database.db,
      hub,
      docker: backend("docker", asked),
      box: backend("upstash-box", asked),
      fake: false,
    });

    const statuses = await sandboxes.statuses(undefined, { refresh: true });

    expect(statuses.map((s) => s.backend)).not.toContain("upstash-box");
    expect(statuses.map((s) => s.backend)).toContain("docker");
    expect(asked.filter((call) => call.startsWith("upstash-box"))).toEqual([]);
  });
});
