import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, RunnerCommand, Session } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  octokitRefsApi,
  REF_LATE_MS,
  REF_READ_MS,
} from "../src/harden/sandboxes/injection/ref-watch";
import {
  PROJECT,
  repoRefs,
  sessionOf,
  settle,
  T0,
  type WatchEnv,
  watched,
} from "./support/ref-watch-env";
import { makeProxyEnv, type ProxyEnv, proxyPush } from "./support/vercel-proxy-env";

/**
 * The fixes' review, F1 and F2, each pinned by the review's probe: a held session's sandbox gets no
 * further GitHub token rule (R1); a ref update that lands after the window is caught by the late
 * re-check (R2); a session moving another session's branch is caught, and a legitimate concurrent
 * push isn't (R3); refs outside branches and tags are read; every reading has a deadline, outside
 * the sandbox's lane, and fails closed; a restart runs the checks it left owed. No network, no
 * real timers: the watch's deadlines and late re-check fire when the test says.
 */

let env: ProxyEnv | null = null;
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (!env) return;
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
  env = null;
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "harden-f2-"));
  dirs.push(dir);
  return dir;
}

/** The proxy env with the watch and the holds wired into its broker. */
async function brokerEnv(repo: ReturnType<typeof repoRefs>) {
  const sessions: Record<string, Session> = {};
  const projects: Record<string, Project> = {};
  const w = watched(repo, folder(), { sessions, projects });
  const e = await makeProxyEnv({ broker: { refs: w.refs, holds: w.holds } });
  sessions[e.session.id] = e.session;
  projects[e.project.id] = e.project;
  env = e;
  return { e, w };
}

const pushed = (commit: string) => async () => ({
  remote: "origin",
  branch: "codeden/feature",
  commit,
});

/** Move the clock past the late re-check and fire it. */
async function late(w: WatchEnv) {
  w.clock.now += REF_LATE_MS;
  w.timer.fire();
  await settle();
}

describe("F1 (R1): a held session's sandbox gets no further token rule", () => {
  it("a second push in the same turn is refused before anything is read or laid", async () => {
    const repo = repoRefs();
    const { e, w } = await brokerEnv(repo);
    await expect(
      e.broker.carry(e.record, proxyPush({ commit: "e".repeat(40) } as never), async () => {
        repo.refs.set("refs/heads/codeden/feature", "e".repeat(40));
        repo.refs.set("refs/heads/main", "f".repeat(40));
        return { remote: "origin", branch: "codeden/feature", commit: "e".repeat(40) };
      }),
    ).rejects.toMatchObject({ code: "security_hold" });
    expect(w.holds.get(e.session.id)?.changes.map((c) => c.ref)).toEqual(["refs/heads/main"]);
    expect(w.contained).toEqual([e.session.id]);
    const reads = repo.reads();
    const writes = e.fake.proxy.writes.length;
    let ran = false;
    const again = e.broker.carry(e.record, proxyPush(), async () => {
      ran = true;
      return {};
    });
    await expect(again).rejects.toMatchObject({ code: "security_hold", status: 409 });
    expect(ran).toBe(false);
    expect(repo.reads()).toBe(reads);
    expect(e.fake.proxy.writes.length).toBe(writes);
    expect(e.fake.proxy.rulesFor(e.name, "github.com")).toEqual([]);
    // A clone or fetch gets no token rule either.
    const clone = {
      name: "workspace.prepare",
      sessionId: e.session.id,
      strategy: "clone",
      remoteUrl: "https://github.com/acme/app.git",
      credential: { username: "x-access-token", password: "fake" },
    } as unknown as RunnerCommand;
    await expect(e.broker.carry(e.record, clone, async () => ({}))).rejects.toMatchObject({
      code: "security_hold",
    });
    // The notice names the refs and what was stopped.
    const body = w.inbox.items[0]?.body ?? "";
    expect(body).toContain("refs/heads/main moved from aaaaaaaaaaaa to ffffffffffff");
    expect(body).toContain("Stopped: its running turn was interrupted");
    expect(body).toContain("on the computer running the app");
  });
});

describe("F2: what the watch sees", () => {
  it("R2: a ref update that lands after the window is caught by the late re-check", async () => {
    const repo = repoRefs();
    const { e, w } = await brokerEnv(repo);
    await e.broker.carry(
      e.record,
      proxyPush({ commit: "e".repeat(40) } as never),
      pushed("e".repeat(40)),
    );
    expect(w.holds.get(e.session.id)).toBeUndefined();
    expect(w.refs.owed()).toBe(1);
    // The slow pack the agent started inside the window ends now.
    repo.refs.set("refs/tags/v0.0.1-late", "9".repeat(40));
    await late(w);
    expect(w.holds.get(e.session.id)).toMatchObject({
      reason: "refs_changed",
      check: "late",
      changes: [{ ref: "refs/tags/v0.0.1-late", before: null, after: "9".repeat(40) }],
    });
    expect(w.refs.owed()).toBe(0);
  });

  it("R2's neighbour: nothing more changed by the late re-check: no notice, nothing owed", async () => {
    const repo = repoRefs();
    const { e, w } = await brokerEnv(repo);
    await e.broker.carry(e.record, proxyPush(), pushed("e".repeat(40)));
    await late(w);
    expect(w.inbox.items).toEqual([]);
    expect(w.refs.owed()).toBe(0);
  });

  it("R3: session A moving session B's branch while both pushes are open is caught, and held on A", async () => {
    const repo = repoRefs();
    const w = watched(repo, folder());
    const a = sessionOf("sa", "codeden/one");
    const b = sessionOf("sb", "codeden/two");
    const at = { owner: "acme", repo: "app" };
    repo.refs.set("refs/heads/codeden/two", "0".repeat(40));
    const one = await w.refs.before(
      at,
      { branch: "codeden/one", commit: "1".repeat(40) },
      a,
      PROJECT,
    );
    const two = await w.refs.before(
      at,
      { branch: "codeden/two", commit: "2".repeat(40) },
      b,
      PROJECT,
    );
    // A's agent force-moves B's branch to a commit B's push never named.
    repo.refs.set("refs/heads/codeden/one", "1".repeat(40));
    repo.refs.set("refs/heads/codeden/two", "6".repeat(40));
    await one.close();
    await two.close();
    expect(w.holds.get("sa")?.changes).toEqual([
      { ref: "refs/heads/codeden/two", before: "0".repeat(40), after: "6".repeat(40) },
    ]);
    // B's own branch is B's: its own comparison doesn't hold it.
    expect(w.holds.get("sb")).toBeUndefined();
  });

  it("R3's neighbour: B's legitimate push landing after A's window but before A's late re-check is B's", async () => {
    const repo = repoRefs();
    const w = watched(repo, folder());
    const a = sessionOf("sa", "codeden/one");
    const b = sessionOf("sb", "codeden/two");
    const at = { owner: "acme", repo: "app" };
    const one = await w.refs.before(
      at,
      { branch: "codeden/one", commit: "1".repeat(40) },
      a,
      PROJECT,
    );
    repo.refs.set("refs/heads/codeden/one", "1".repeat(40));
    await one.close();
    w.clock.now += 60_000;
    const two = await w.refs.before(
      at,
      { branch: "codeden/two", commit: "2".repeat(40) },
      b,
      PROJECT,
    );
    repo.refs.set("refs/heads/codeden/two", "2".repeat(40));
    await two.close();
    await late(w);
    expect(w.inbox.items).toEqual([]);
    expect(w.refs.owed()).toBe(0);
  });

  it("refs outside branches and tags (notes, stashes, any namespace) are compared; GitHub's pull refs aren't", async () => {
    const repo = repoRefs();
    repo.refs.set("refs/pull/7/head", "7".repeat(40));
    const { e, w } = await brokerEnv(repo);
    await expect(
      e.broker.carry(e.record, proxyPush(), async () => {
        repo.refs.set("refs/notes/commits", "8".repeat(40));
        repo.refs.set("refs/custom/anything", "8".repeat(40));
        repo.refs.set("refs/pull/7/head", "9".repeat(40));
        return { remote: "origin", branch: "codeden/feature" };
      }),
    ).rejects.toMatchObject({ code: "security_hold" });
    expect(w.holds.get(e.session.id)?.changes.map((c) => c.ref)).toEqual([
      "refs/custom/anything",
      "refs/notes/commits",
    ]);
  });

  it("the Octokit reading asks matching-refs without a prefix and keeps every namespace", async () => {
    const asked: unknown[] = [];
    const api = octokitRefsApi(async (fn) =>
      fn({
        rest: { git: { listMatchingRefs: "list" } },
        paginate: async (_fn: unknown, params: unknown) => {
          asked.push(params);
          return [
            { ref: "refs/heads/main", object: { sha: "a" } },
            { ref: "refs/notes/commits", object: { sha: "b" } },
            { ref: "refs/stash", object: { sha: "c" } },
          ] as never;
        },
      }),
    );
    const refs = await api.refs("acme", "app");
    expect(asked).toEqual([{ owner: "acme", repo: "app", ref: "", per_page: 100 }]);
    expect([...refs.keys()]).toEqual(["refs/heads/main", "refs/notes/commits", "refs/stash"]);
  });
});

describe("F2 (minor 2): every reading has a deadline, outside the sandbox's lane, and fails closed", () => {
  it("a hung reading before: the push is refused at the deadline, and the lane stays free meanwhile", async () => {
    const repo = repoRefs();
    const { e, w } = await brokerEnv(repo);
    repo.hang(true);
    let ran = false;
    const push = e.broker.carry(e.record, proxyPush(), async () => {
      ran = true;
      return {};
    });
    await settle();
    // The sandbox's lane isn't held: a key write (a link's) goes through now.
    await expect(
      e.keys.prepare({ backend: e.backend, name: e.name, base: { mode: "open" } }, "codex", null),
    ).resolves.toBeDefined();
    expect(w.timer.pending()).toBe(1);
    w.timer.fire();
    await expect(push).rejects.toMatchObject({
      code: "sandbox_push_refused",
      message: expect.stringContaining(`within ${REF_READ_MS / 1000} s`),
    });
    expect(ran).toBe(false);
    expect(e.fake.proxy.rulesFor(e.name, "github.com")).toEqual([]);
  });

  it("a hung reading after: the session is held, the check not completed", async () => {
    const repo = repoRefs();
    const { e, w } = await brokerEnv(repo);
    const push = e.broker.carry(e.record, proxyPush(), async () => {
      repo.hang(true);
      return { remote: "origin", branch: "codeden/feature" };
    });
    for (let i = 0; i < 20 && w.timer.pending() === 0; i += 1) await settle();
    w.timer.fire();
    await expect(push).rejects.toMatchObject({ code: "security_hold" });
    expect(w.holds.get(e.session.id)).toMatchObject({ reason: "refs_unreadable", check: "after" });
    expect(w.inbox.items[0]?.body).toContain("the check couldn't be completed");
  });

  it("a late re-check that can't read the refs is tried once more, then holds the session", async () => {
    const repo = repoRefs();
    const { e, w } = await brokerEnv(repo);
    await e.broker.carry(e.record, proxyPush(), pushed("e".repeat(40)));
    repo.fail(true);
    await late(w);
    expect(w.holds.get(e.session.id)).toBeUndefined();
    expect(w.refs.owed()).toBe(1);
    await late(w);
    expect(w.holds.get(e.session.id)).toMatchObject({ reason: "refs_unreadable", check: "late" });
  });
});

describe("F2: a restart keeps the checks owed", () => {
  it("a window open when the server stopped is checked at start", async () => {
    const repo = repoRefs();
    const dir = folder();
    const s = sessionOf("s-restart", "codeden/feature");
    const w = watched(repo, dir, { sessions: { [s.id]: s }, projects: { [PROJECT.id]: PROJECT } });
    await w.refs.before({ owner: "acme", repo: "app" }, { branch: "codeden/feature" }, s, PROJECT);
    // The server stops with the rule live; meanwhile a tag appears.
    repo.refs.set("refs/tags/while-down", "5".repeat(40));
    const again = w.restart();
    expect(again.owed()).toBe(1);
    w.timer.fire();
    await settle();
    expect(w.holds.get(s.id)).toMatchObject({ check: "late", reason: "refs_changed" });
    expect(again.owed()).toBe(0);
  });

  it("a late re-check owed at the restart runs, and finds nothing new", async () => {
    const repo = repoRefs();
    const dir = folder();
    const s = sessionOf("s-late", "codeden/feature");
    const w = watched(repo, dir, { sessions: { [s.id]: s }, projects: { [PROJECT.id]: PROJECT } });
    const window = await w.refs.before(
      { owner: "acme", repo: "app" },
      { branch: "codeden/feature" },
      s,
      PROJECT,
    );
    await window.close();
    expect(w.clock.now).toBe(T0);
    const again = w.restart();
    expect(again.owed()).toBe(1);
    w.timer.fire();
    await settle();
    expect(again.owed()).toBe(0);
    expect(w.holds.view(false).holds).toEqual([]);
  });
});
