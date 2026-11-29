import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  type HardenGitConfigEntry,
  hardenPushWindowMs,
  hardenSandboxRefFor,
  type InboxItem,
  type Project,
  type RunnerCommand,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { PUSH_REPLY_MARGIN_MS } from "../src/harden/sandboxes/injection/github";
import {
  type NoticeInbox,
  RefNotices,
  type RefsApi,
  RefWatch,
  refChanges,
} from "../src/harden/sandboxes/injection/ref-watch";
import { retryMustStop } from "../src/harden/sandboxes/lifecycle-must-stop";
import { MustStopBook } from "../src/harden/sandboxes/must-stop";
import { guardSandboxPush } from "../src/harden/sandboxes/push-guard";
import {
  makeProxyEnv,
  PROXY_GITHUB_TOKEN,
  PROXY_URL,
  type ProxyEnv,
  proxyCredential,
  proxyPush,
} from "./support/vercel-proxy-env";

/**
 * The final review's C8 findings, each pinned by its probe: a fail-closed stop that fails is
 * retried until confirmed (I-B, P-L1); one lane per sandbox, even around that stop (minor 1,
 * P-L2); a sandbox that stopped by itself mid-operation keeps its real error (minor 2); the token
 * goes only to the project's own repository (minor 5); and the push window (I-A): its refs are
 * read before and after by the server, anything else that changed is a security notice that holds
 * the session, and the window ends at a cap sized to the push. Over the scripted SDK; no network.
 */

const clone = {
  name: "workspace.prepare",
  sessionId: "22222222-2222-4222-8222-222222222222",
  strategy: "clone",
  remoteUrl: PROXY_URL,
  credential: proxyCredential,
} as unknown as RunnerCommand;

let env: ProxyEnv | null = null;
afterEach(async () => {
  if (!env) return;
  await env.fake.close();
  rmSync(env.dir, { recursive: true, force: true });
  env = null;
});

const ok = async () => ({ remote: "origin", branch: "codeden/feature" });

describe("I-B: a fail-closed stop that fails is retried until it is confirmed (P-L1)", () => {
  it("books the sandbox, refuses everything on it, and the tick stops it once the provider answers", async () => {
    let book: MustStopBook | null = null;
    const e = await makeProxyEnv({
      // The provider's API is down: the stop fails too (P-L1's probe threw here).
      failClosed: (target, reason) => {
        book?.add(target.backend.id, target.name, reason);
        throw new Error("Vercel's API is unreachable");
      },
      refusal: (target) => book?.refusal(target.backend.id, target.name) ?? null,
    });
    env = e;
    const file = join(e.dir, "harden-sandboxes", "must-stop.json");
    book = new MustStopBook(file);
    e.fake.proxy.blindProbes = true;
    await expect(e.broker.carry(e.record, proxyPush(), ok)).rejects.toMatchObject({
      code: "sandbox_policy_unconfirmed",
    });
    // The stop failed: the sandbox still runs, and it is booked, durably, as one that must stop.
    expect((await e.driver.get(e.name))?.state).toBe("running");
    expect(new MustStopBook(file).get("vercel-sandbox", e.name)?.reason).toMatch(
      /couldn't be confirmed removed/,
    );
    // Nothing reaches it meanwhile: no operation, no link, no resume.
    await expect(e.broker.carry(e.record, clone, ok)).rejects.toMatchObject({
      code: "sandbox_must_stop",
    });
    e.backend.guards.linkRefusal.push((name) => book?.refusal("vercel-sandbox", name) ?? null);
    expect(e.backend.linkRefused(e.name)).toMatch(/must stop/);
    await expect(e.backend.start(hardenSandboxRefFor("vercel-sandbox", e.name))).rejects.toThrow(
      /must stop/,
    );
    // The minute tick: the provider still fails once, then answers.
    let down = true;
    const deps = {
      book,
      recordOf: () => undefined,
      session: () => undefined,
      stop: async (b: typeof e.backend, name: string) => {
        if (down) throw new Error("still unreachable");
        await b.stop(hardenSandboxRefFor(b.id, name));
      },
      confirmed: (b: typeof e.backend, name: string) => e.lanes.reopen({ backend: b, name }),
    };
    expect(await retryMustStop(deps, e.backend)).toBe(false);
    expect(book.get("vercel-sandbox", e.name)).toMatchObject({
      attempts: 1,
      lastError: "still unreachable",
    });
    down = false;
    expect(await retryMustStop(deps, e.backend)).toBe(true);
    expect((await e.driver.get(e.name))?.state).toBe("stopped");
    expect(book.all()).toEqual([]);
    expect(new MustStopBook(file).all()).toEqual([]);
    expect(e.lanes.closedReason({ backend: e.backend, name: e.name })).toBeNull();
  });

  it("a sandbox already stopped (or gone) when the tick looks leaves the book at once", async () => {
    env = await makeProxyEnv();
    const book = new MustStopBook(join(env.dir, "must-stop.json"));
    book.add("vercel-sandbox", env.name, "a rule couldn't be confirmed removed");
    await env.fake.halt(env.name);
    let stops = 0;
    const deps = {
      book,
      recordOf: () => undefined,
      session: () => undefined,
      stop: async () => {
        stops += 1;
      },
      confirmed: () => undefined,
    };
    await retryMustStop(deps, env.backend);
    expect(stops).toBe(0);
    expect(book.all()).toEqual([]);
  });
});

describe("minor 1: one lane per sandbox, even around a fail-closed stop (P-L2)", () => {
  it("work queued behind the failure, and work asked for after, is refused and never runs", async () => {
    env = await makeProxyEnv();
    const e = env;
    e.fake.proxy.blindProbes = true;
    let inFlight = 0;
    let most = 0;
    const ran: string[] = [];
    const runner = async (command: RunnerCommand) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      ran.push(command.name);
      await new Promise((r) => setImmediate(r));
      inFlight -= 1;
      return {};
    };
    const first = e.broker.carry(e.record, proxyPush(), runner);
    const queued = e.broker.carry(e.record, clone, runner);
    await expect(first).rejects.toMatchObject({ code: "sandbox_policy_unconfirmed" });
    await expect(queued).rejects.toMatchObject({ code: "sandbox_must_stop" });
    await expect(e.broker.carry(e.record, clone, runner)).rejects.toMatchObject({
      code: "sandbox_must_stop",
    });
    expect(ran).toEqual(["harden.git.push"]);
    expect(most).toBe(1);
    // A key write (a link) is refused the same way: no second writer on the sandbox.
    await expect(
      e.keys.prepare({ backend: e.backend, name: e.name, base: { mode: "open" } }, "codex", null),
    ).rejects.toMatchObject({ code: "sandbox_must_stop" });
  });
});

describe("minor 2: a sandbox that stopped by itself mid-operation", () => {
  it("keeps the operation's own error, with no fail-closed stop", async () => {
    env = await makeProxyEnv();
    const e = env;
    await expect(
      e.broker.carry(e.record, clone, async () => {
        await e.fake.halt(e.name);
        throw new Error("the link to the runner dropped");
      }),
    ).rejects.toThrow("the link to the runner dropped");
    expect(e.stops).toEqual([]);
    expect(e.lanes.closedReason({ backend: e.backend, name: e.name })).toBeNull();
  });
});

describe("minor 5: the token goes only to the project's own repository", () => {
  it("refuses another repository's URL before anything is laid", async () => {
    env = await makeProxyEnv();
    const other = proxyPush({ url: "https://github.com/acme/elsewhere.git" } as never);
    await expect(env.broker.carry(env.record, other, ok)).rejects.toMatchObject({
      code: "sandbox_push_refused",
      message: expect.stringContaining("isn't the project's GitHub repository"),
    });
    expect(env.fake.proxy.writes).toEqual([]);
    // The project's own, in another case, is the same repository.
    const upper = proxyPush({ url: "https://github.com/ACME/App.git" } as never);
    await expect(env.broker.carry(env.record, upper, ok)).resolves.toBeDefined();
  });
});

/** An inbox in memory: what the notices put, as the inbox service lists it. */
function memoryInbox(): NoticeInbox & { items: InboxItem[] } {
  const items: InboxItem[] = [];
  return {
    items,
    put(item) {
      const at = items.findIndex((i) => i.id === item.id);
      if (at >= 0) items[at] = item;
      else items.push(item);
      return item;
    },
    list: ({ sessionId }) => items.filter((i) => !sessionId || i.sessionId === sessionId),
  };
}

/** A repository's refs on "GitHub", which the test (as the agent) changes mid-push. */
function repoRefs() {
  const refs = new Map([
    ["refs/heads/main", "a".repeat(40)],
    ["refs/heads/codeden/feature", "b".repeat(40)],
    ["refs/heads/release", "c".repeat(40)],
    ["refs/tags/v1.0.0", "d".repeat(40)],
  ]);
  let failing = false;
  const api: RefsApi = {
    refs: async () => {
      if (failing) throw new Error("GitHub answered 502");
      return new Map(refs);
    },
  };
  return { refs, api, fail: (on: boolean) => (failing = on) };
}

function watched(repo: ReturnType<typeof repoRefs>) {
  const inbox = memoryInbox();
  const notes: string[] = [];
  const notices = new RefNotices({
    inbox,
    note: (_id, message) => notes.push(message),
    now: () => Date.parse("2026-11-29T10:00:00Z"),
  });
  const refs = new RefWatch({ api: () => repo.api, notices });
  return { inbox, notes, notices, refs };
}

describe("I-A: the push window", () => {
  it("another branch moved, a tag made or one deleted while the rule was live: a notice, and the session is held", async () => {
    const repo = repoRefs();
    const w = watched(repo);
    env = await makeProxyEnv({ broker: { refs: w.refs } });
    const e = env;
    await e.broker.carry(e.record, proxyPush(), async () => {
      // The session's own push, and what an agent holding the placeholder could do beside it.
      repo.refs.set("refs/heads/codeden/feature", "e".repeat(40));
      repo.refs.set("refs/heads/main", "f".repeat(40));
      repo.refs.set("refs/tags/v9.9.9", "f".repeat(40));
      repo.refs.delete("refs/heads/release");
      return { remote: "origin", branch: "codeden/feature" };
    });
    expect(w.inbox.items).toHaveLength(1);
    const item = w.inbox.items[0] as InboxItem;
    expect(item).toMatchObject({ kind: "message", priority: "high", notify: "needs_you" });
    expect(item.body).toContain("refs/heads/main moved from aaaaaaaaaaaa to ffffffffffff");
    expect(item.body).toContain("refs/tags/v9.9.9 created");
    expect(item.body).toContain("refs/heads/release deleted");
    expect(item.body).not.toContain("codeden/feature");
    expect(item.body).not.toContain(PROXY_GITHUB_TOKEN);
    expect(w.notes[0]).toMatch(/Security notice/);
    // Held until the person looks: no message or answer starts a turn.
    expect(w.notices.held(e.session.id)).toMatch(/held by a security notice/);
    expect(() => w.notices.assertNotHeld(e.session.id)).toThrow(
      expect.objectContaining({ code: "security_hold", status: 409 }),
    );
    w.inbox.put({ ...item, status: "dismissed" });
    expect(w.notices.held(e.session.id)).toBeNull();
  });

  it("only the session's own branch moved: no notice", async () => {
    const repo = repoRefs();
    const w = watched(repo);
    env = await makeProxyEnv({ broker: { refs: w.refs } });
    await env.broker.carry(env.record, proxyPush(), async () => {
      repo.refs.set("refs/heads/codeden/feature", "e".repeat(40));
      return { remote: "origin", branch: "codeden/feature" };
    });
    expect(w.inbox.items).toEqual([]);
  });

  it("refs that can't be read before: no window opens; after: reported as not known", async () => {
    const repo = repoRefs();
    const w = watched(repo);
    env = await makeProxyEnv({ broker: { refs: w.refs } });
    const e = env;
    repo.fail(true);
    let ran = false;
    await expect(
      e.broker.carry(e.record, proxyPush(), async () => {
        ran = true;
        return {};
      }),
    ).rejects.toMatchObject({ code: "sandbox_push_refused" });
    expect(ran).toBe(false);
    expect(e.fake.proxy.writes).toEqual([]);
    repo.fail(false);
    await e.broker.carry(e.record, proxyPush(), async () => {
      repo.fail(true);
      return {};
    });
    expect(w.inbox.items[0]?.body).toMatch(/couldn't be read again after/);
    expect(w.notices.held(e.session.id)).not.toBeNull();
  });

  it("two pushes of this server at the same time excuse each other's own branch", async () => {
    const repo = repoRefs();
    const w = watched(repo);
    const one = await w.refs.before({ owner: "acme", repo: "app" }, "codeden/one");
    const two = await w.refs.before({ owner: "acme", repo: "app" }, "codeden/two");
    repo.refs.set("refs/heads/codeden/one", "1".repeat(40));
    repo.refs.set("refs/heads/codeden/two", "2".repeat(40));
    const session = { id: "s", rootThreadId: null, issue: null, pr: null } as unknown as Session;
    await one.close(session, { id: "p" } as Project);
    await two.close(session, { id: "p" } as Project);
    expect(w.inbox.items).toEqual([]);
  });

  it("the window ends at its cap: the rule comes off though the runner never answers", async () => {
    let fire: (error: Error) => void = () => undefined;
    const caps: number[] = [];
    env = await makeProxyEnv({
      broker: {
        deadline: (ms) => {
          caps.push(ms);
          return {
            promise: new Promise<never>((_, reject) => {
              fire = reject;
            }),
            cancel: () => undefined,
          };
        },
      },
    });
    const e = env;
    let ruled = 0;
    const carried = e.broker.carry(
      e.record,
      proxyPush({ timeoutMs: 20_000 } as never),
      async () => {
        ruled = e.fake.proxy.rulesFor(e.name, "github.com").length;
        return new Promise<never>(() => undefined);
      },
    );
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(ruled).toBe(1);
    fire(new Error("the push's window ended"));
    await expect(carried).rejects.toThrow("the push's window ended");
    expect(caps).toEqual([20_000 + PUSH_REPLY_MARGIN_MS]);
    expect(e.fake.proxy.rulesFor(e.name, "github.com")).toEqual([]);
  });

  it("the push rule sizes the window from what the runner says the push holds", async () => {
    const own = "codeden/fix-a1b2";
    const url = "https://github.com/acme/widgets.git";
    const config: HardenGitConfigEntry[] = [
      { scope: "local", key: "remote.origin.url", value: url },
      { scope: "local", key: "remote.origin.fetch", value: "+refs/heads/*:refs/remotes/origin/*" },
    ];
    const asked: RunnerCommand[] = [];
    const client = {
      request: async (command: RunnerCommand) => {
        asked.push(command);
        return { config, hooks: [], truncated: false, pushBytes: 10 * 1024 * 1024 };
      },
    };
    const session = {
      id: "33333333-3333-4333-8333-333333333333",
      projectId: "p1",
      branch: own,
      cwd: "/ws/s1",
      worktreePath: null,
      baseBranch: "main",
    } as unknown as Session;
    const project = {
      id: "p1",
      kind: "github",
      defaultBranch: "main",
      github: { owner: "acme", repo: "widgets", defaultBranch: "main" },
    } as unknown as Project;
    const record = { id: "r1", sandboxRef: "sbx", sessionId: session.id } as RunnerRecord;
    const out = await guardSandboxPush(
      { session: () => session, project: () => project, githubDefault: () => "main" },
      record,
      { name: "git.push", cwd: "/ws/s1", branch: own, setUpstream: true },
      client as never,
    );
    expect(asked[0]).toMatchObject({ name: "harden.git.inspect", branch: own });
    expect(out).toMatchObject({
      name: "harden.git.push",
      timeoutMs: hardenPushWindowMs(10 * 1024 * 1024),
    });
    expect(hardenPushWindowMs(10 * 1024 * 1024)).toBe(40_000);
  });

  it("refChanges leaves the excused branches out and names the rest", () => {
    const before = new Map([
      ["refs/heads/a", "1"],
      ["refs/tags/t", "2"],
    ]);
    const after = new Map([
      ["refs/heads/a", "9"],
      ["refs/tags/t", "3"],
    ]);
    expect(refChanges(before, after, new Set(["a"]))).toEqual([
      { ref: "refs/tags/t", before: "2", after: "3" },
    ]);
  });
});
