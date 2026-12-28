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
import { hardenSandboxRefFor } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { writeJsonAtomic } from "../src/harden/sandboxes/atomic-file";
import { retryMustStop } from "../src/harden/sandboxes/lifecycle-must-stop";
import { MustStopBook } from "../src/harden/sandboxes/must-stop";
import { hardenMustStopRoutes } from "../src/harden/sandboxes/must-stop-routes";
import { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import type { AppServices } from "../src/services/container";
import { ServiceError } from "../src/services/errors";
import { makeProxyEnv, type ProxyEnv } from "./support/vercel-proxy-env";

/**
 * The last fix round's minor 1: a record of sandboxes that must stop that can't be read fails
 * closed. The review's probe cut the file off: `refusal()` was null for the booked sandbox, and
 * one `add` overwrote the file with the new entry only. Now every sandbox is refused, the file is
 * kept as it is, the tick stops every recorded sandbox, and only a repair on this computer (the
 * file set aside, never deleted) followed by a tick that confirms each recorded one stopped lets
 * them be used again. Over the scripted SDK; no network.
 */

let env: ProxyEnv | null = null;
afterEach(async () => {
  if (!env) return;
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
  env = null;
});

const BACKEND = "vercel-sandbox";

/** A booked file cut off mid-write, as the probe made it. */
function cutOff(file: string, name: string): string {
  mkdirSync(join(file, ".."), { recursive: true });
  const whole = JSON.stringify({
    sandboxes: [
      {
        backend: BACKEND,
        name,
        reason: "a rule couldn't be confirmed removed",
        since: "2026-11-29T10:00:00.000Z",
        attempts: 0,
        lastError: null,
      },
    ],
  });
  const text = whole.slice(0, Math.floor(whole.length / 2));
  writeFileSync(file, text);
  return text;
}

function tickDeps(e: ProxyEnv, book: MustStopBook, stops: string[]) {
  return {
    book,
    recordOf: () => undefined,
    session: () => undefined,
    stop: async (b: typeof e.backend, name: string) => {
      stops.push(name);
      await b.stop(hardenSandboxRefFor(b.id, name));
    },
    confirmed: (b: typeof e.backend, name: string) => e.lanes.reopen({ backend: b, name }),
  };
}

describe("an unreadable must-stop record fails closed (minor 1, the probe)", () => {
  it("a cut-off file refuses the booked sandbox and every other, and is never written over", async () => {
    env = await makeProxyEnv();
    const file = join(env.dir, "harden-sandboxes", "must-stop.json");
    const text = cutOff(file, env.name);
    const logs: string[] = [];
    const book = new MustStopBook(
      file,
      () => Date.parse("2026-11-29T11:00:00.000Z"),
      (m) => logs.push(m),
    );
    expect(book.refusal(BACKEND, env.name)).toMatch(/couldn't be read/);
    expect(book.refusal(BACKEND, "any-other")).toMatch(/treated as one that must stop/);
    expect(book.state()).toMatchObject({ state: "unreadable", setAsideAs: null });
    // The probe's second half: an add no longer replaces what the file held.
    book.add(BACKEND, "other", "another rule couldn't be confirmed removed");
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(book.get(BACKEND, "other")).toBeDefined();
    // A restart reads the same file: still refused.
    expect(new MustStopBook(file).refusal(BACKEND, env.name)).toMatch(/couldn't be read/);
    // Nothing reaches it: no link, no resume.
    env.backend.guards.linkRefusal.push((name) => book.refusal(BACKEND, name));
    expect(env.backend.linkRefused(env.name)).toMatch(/must stop/);
  });

  it("a wrong shape or a poisoned entry is unreadable too", () => {
    const dir = mkdtempSync(join(tmpdir(), "harden-must-stop-"));
    try {
      const cases = [
        JSON.stringify({ sandboxes: "everything" }),
        JSON.stringify([]),
        JSON.stringify(null),
        JSON.stringify({ sandboxes: [{ backend: BACKEND, name: 7 }] }),
        JSON.stringify({ sandboxes: [{ backend: BACKEND, name: "x", reason: "r" }] }),
      ];
      for (const [i, body] of cases.entries()) {
        const file = join(dir, `must-stop-${i}.json`);
        writeFileSync(file, body);
        expect(new MustStopBook(file).refusal(BACKEND, "x"), body).toMatch(/couldn't be read/);
      }
      // A missing file is a fresh install, not an unreadable one.
      expect(new MustStopBook(join(dir, "absent.json")).refusal(BACKEND, "x")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the tick stops every recorded sandbox; only a repair and a confirming tick clear it", async () => {
    let book: MustStopBook | null = null;
    // The lanes ask the book, as `wire.ts` sets them up.
    const e = await makeProxyEnv({
      refusal: (target) => book?.refusal(target.backend.id, target.name) ?? null,
    });
    env = e;
    const file = join(e.dir, "harden-sandboxes", "must-stop.json");
    cutOff(file, e.name);
    let clock = Date.parse("2026-11-29T11:00:00.000Z");
    book = new MustStopBook(file, () => clock);
    e.backend.recordedNames = () => [e.name];
    const stops: string[] = [];
    const deps = tickDeps(e, book, stops);
    expect((await e.driver.get(e.name))?.state).toBe("running");
    await retryMustStop(deps, e.backend);
    // Stopped, but still refused: the file isn't repaired, so what it held isn't known.
    expect(stops).toEqual([e.name]);
    expect((await e.driver.get(e.name))?.state).toBe("stopped");
    await retryMustStop(deps, e.backend);
    expect(book.refusal(BACKEND, e.name)).toMatch(/couldn't be read/);
    expect(e.lanes.closedReason({ backend: e.backend, name: e.name })).toMatch(/couldn't be read/);
    // The repair sets the file aside (never deletes it); refused until a tick confirms.
    clock += 60_000;
    expect(book.repair()).toMatchObject({ state: "repaired" });
    const aside = readdirSync(join(e.dir, "harden-sandboxes")).filter((f) =>
      f.startsWith("must-stop.json.unreadable-"),
    );
    expect(aside).toHaveLength(1);
    expect(book.refusal(BACKEND, e.name)).toMatch(/until it is repaired/);
    await retryMustStop(deps, e.backend);
    expect(book.refusal(BACKEND, e.name)).toBeNull();
    expect(book.state()).toMatchObject({ state: "repaired" });
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ sandboxes: [] });
  });

  it("after a repair, a recorded sandbox whose stop isn't confirmed keeps everything refused", async () => {
    const e = await makeProxyEnv();
    env = e;
    const file = join(e.dir, "harden-sandboxes", "must-stop.json");
    cutOff(file, e.name);
    const book = new MustStopBook(file);
    e.backend.recordedNames = () => [e.name];
    book.repair();
    let down = true;
    const deps = {
      ...tickDeps(e, book, []),
      stop: async (b: typeof e.backend, name: string) => {
        if (down) throw new Error("Vercel's API is unreachable");
        await b.stop(hardenSandboxRefFor(b.id, name));
      },
    };
    await retryMustStop(deps, e.backend);
    expect((await e.driver.get(e.name))?.state).toBe("running");
    expect(book.refusal(BACKEND, e.name)).toMatch(/until it is repaired/);
    down = false;
    expect(await retryMustStop(deps, e.backend)).toBe(true);
    expect(book.refusal(BACKEND, e.name)).toBeNull();
  });

  it("an entry booked while unreadable is kept and written once repaired", async () => {
    env = await makeProxyEnv();
    const file = join(env.dir, "harden-sandboxes", "must-stop.json");
    cutOff(file, env.name);
    const book = new MustStopBook(file);
    book.add(BACKEND, "booked-meanwhile", "a link's port couldn't be confirmed closed");
    book.repair();
    expect(new MustStopBook(file).get(BACKEND, "booked-meanwhile")?.reason).toMatch(/port/);
    expect(book.refusal(BACKEND, "booked-meanwhile")).toMatch(/must stop and its stop/);
    // The tick: the provider has no such sandbox (gone), so it leaves the book, and with nothing
    // else recorded on the backend, the backend is trusted again.
    env.backend.recordedNames = () => [];
    await retryMustStop(tickDeps(env, book, []), env.backend);
    expect(book.get(BACKEND, "booked-meanwhile")).toBeUndefined();
    expect(book.refusal(BACKEND, "anything")).toBeNull();
  });
});

describe("the repair route is this computer's", () => {
  it("another device gets 403; this computer sets the file aside", async () => {
    env = await makeProxyEnv();
    const file = join(env.dir, "harden-sandboxes", "must-stop.json");
    cutOff(file, env.name);
    const book = new MustStopBook(file);
    // The route asks for the fork's service; only its book is used.
    const sandboxes = Object.assign(Object.create(HardenSandboxService.prototype), {
      injection: { mustStop: book },
    });
    const app = hardenMustStopRoutes({ sandboxes } as unknown as AppServices);
    // The server's own error handler, as far as this route needs it.
    app.onError((error, c) =>
      error instanceof ServiceError
        ? c.json({ code: error.code, message: error.message }, error.status)
        : c.json({ code: "internal" }, 500),
    );
    const remote = await app.request(
      "/must-stop/repair",
      { method: "POST" },
      { incoming: { socket: { remoteAddress: "192.168.1.20" } } },
    );
    expect(remote.status).toBe(403);
    expect(await remote.json()).toMatchObject({ code: "this_computer_only" });
    expect(book.state()).toMatchObject({ state: "unreadable" });
    const local = await app.request(
      "/must-stop/repair",
      { method: "POST" },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
    expect(local.status).toBe(200);
    expect(await local.json()).toMatchObject({ book: { state: "repaired" } });
  });
});

describe("atomic writes", () => {
  it("leave the file whole and no temporary file behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "harden-atomic-"));
    try {
      const file = join(dir, "nested", "book.json");
      writeJsonAtomic(file, { sandboxes: [1, 2, 3] });
      writeJsonAtomic(file, { sandboxes: [4] });
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ sandboxes: [4] });
      expect(readdirSync(join(dir, "nested"))).toEqual(["book.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
