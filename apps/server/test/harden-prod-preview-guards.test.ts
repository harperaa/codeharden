import { HARDEN_PROD_PREVIEW_NOTICE, type SecretKey, type Session } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  credentialsRefusal,
  credentialsStartRefusal,
  REFUSALS,
  startRefusal,
} from "../src/harden/prod-preview/eligibility";
import { gitFacts } from "../src/harden/prod-preview/git-facts";
import { recordCredentialsStart } from "../src/harden/prod-preview/record";
import { maskTokens } from "../src/harden/prod-preview/run";
import { hardenPreviewSecrets } from "../src/harden/prod-preview/secrets";
import { firstDifference, sandboxesDifference } from "../src/harden/prod-preview/verify";
import { hardenPreviewWatchdog } from "../src/harden/prod-preview/watchdog";
import type { SecretStore } from "../src/services/secrets";

/** A keychain that records every call; nothing in it is real. */
function keychain(values: Record<string, string> = {}) {
  const calls: string[] = [];
  const store: SecretStore = {
    backend: "keyring",
    get: async (key) => {
      calls.push(`get ${key}`);
      return values[key] ?? null;
    },
    set: async (key) => {
      calls.push(`set ${key}`);
    },
    delete: async (key) => {
      calls.push(`delete ${key}`);
    },
  };
  return { store, calls };
}

describe("a preview's secret store", () => {
  it("leaves a server that isn't a preview alone", () => {
    const { store } = keychain();
    expect(hardenPreviewSecrets(store, {})).toBe(store);
  });

  it("without credentials, never touches the keychain", async () => {
    for (const value of ["none", "read:../../x", "anything"]) {
      const { store, calls } = keychain({ "github.token": "real" });
      const preview = hardenPreviewSecrets(store, { CODEHARDEN_PREVIEW_SECRETS: value });
      expect(await preview.get("github.token")).toBeNull();
      await preview.set("github.token", "fake");
      await preview.delete("github.token");
      expect(calls).toEqual([]);
    }
  });

  it("with credentials, reads the installed home's entries and never writes there", async () => {
    const { store, calls } = keychain({ "github.token": "real", "anthropic.apiKey": "k" });
    const preview = hardenPreviewSecrets(store, { CODEHARDEN_PREVIEW_SECRETS: "read:default" });
    expect(await preview.get("github.token")).toBe("real");
    await preview.set("github.token", "changed");
    expect(await preview.get("github.token")).toBe("changed");
    await preview.delete("anthropic.apiKey");
    expect(await preview.get("anthropic.apiKey")).toBeNull();
    expect(calls.filter((c) => !c.startsWith("get "))).toEqual([]);
  });

  it("reads a fork key under a non-default home's own account", async () => {
    const key = "harden.vercel.token" as SecretKey;
    const { store, calls } = keychain();
    const preview = hardenPreviewSecrets(store, {
      CODEHARDEN_PREVIEW_SECRETS: "read:0123456789ab",
    });
    await preview.get(key);
    await preview.get("github.token");
    // The fork's key under that home's own account; upstream's key as it is (it isn't namespaced).
    expect(calls).toEqual(["get harden.vercel.token@home-0123456789ab", "get github.token"]);
  });
});

const user = (over: Partial<Session> = {}) =>
  ({
    id: "s1",
    projectId: "p1",
    role: "agent",
    automationRunId: null,
    issue: null,
    worktreePath: "/w",
    ...over,
  }) as Session;

describe("the credentials tick", () => {
  it("is offered for a person's own session", () => {
    expect(credentialsRefusal(user(), null)).toBeNull();
  });

  it("is refused for the factory, a PM, the orchestrator and automations", () => {
    for (const kind of ["pm", "orchestrator", "automation"] as const) {
      expect(credentialsRefusal(user({ startedBy: { kind } }), null)).toMatch(/not by you/);
    }
    expect(credentialsRefusal(user({ automationRunId: "r1" }), null)).toMatch(/not by you/);
    expect(
      credentialsRefusal(
        user({
          forkedFrom: { sessionId: "s0", startedBy: { kind: "pm" } } as Session["forkedFrom"],
        }),
        null,
      ),
    ).toMatch(/continues work/);
  });

  it("is refused for an issue whose author isn't trusted, or can't be checked", () => {
    const onIssue = user({ issue: { number: 7, url: "https://github.com/o/r/issues/7" } });
    expect(credentialsRefusal(onIssue, { trusted: false, author: "stranger" })).toMatch(
      /@stranger/,
    );
    expect(credentialsRefusal(onIssue, null)).toMatch(/Couldn't check/);
    expect(credentialsRefusal(onIssue, { trusted: true, author: "me" })).toBeNull();
  });

  it("needs the named acknowledgement for protected files, or when changes are unknown", () => {
    const base = { refusal: null, acknowledged: false };
    expect(credentialsStartRefusal({ ...base, protectedChanged: [] })).toBeNull();
    expect(credentialsStartRefusal({ ...base, protectedChanged: ["scripts/harden/x.sh"] })).toMatch(
      /protected/,
    );
    expect(credentialsStartRefusal({ ...base, protectedChanged: null })).toMatch(
      /couldn't be told/,
    );
    expect(
      credentialsStartRefusal({ refusal: null, acknowledged: true, protectedChanged: ["a"] }),
    ).toBeNull();
    expect(
      credentialsStartRefusal({ refusal: "no", acknowledged: true, protectedChanged: [] }),
    ).toBe("no");
  });
});

describe("starting at all", () => {
  const input = {
    remote: false,
    platform: "darwin" as NodeJS.Platform,
    previewInstance: false,
    session: user({ worktreePath: "/does/not/exist" }),
    sandboxed: false,
    othersActive: 0,
  };
  it("is refused from another device, on Windows, inside a preview and in a sandbox", () => {
    expect(startRefusal({ ...input, remote: true })).toBe(REFUSALS.remote);
    expect(startRefusal({ ...input, platform: "win32" })).toBe(REFUSALS.windows);
    expect(startRefusal({ ...input, previewInstance: true })).toBe(REFUSALS.insidePreview);
    expect(startRefusal({ ...input, sandboxed: true })).toBe(REFUSALS.sandboxed);
    expect(startRefusal({ ...input, session: user({ worktreePath: null }) })).toBe(
      REFUSALS.noWorktree,
    );
    expect(startRefusal(input)).toBe(REFUSALS.worktreeGone);
  });
});

describe("the record of a credentials start", () => {
  const record = {
    event: "credentials_start" as const,
    at: "2026-12-01T10:00:00.000Z",
    from: "this_computer" as const,
    branch: "codeden/x",
    head: "a".repeat(40),
    changedFiles: 4,
    protectedAcknowledged: false,
  };
  it("goes into the session's timeline through the event log", () => {
    const append = vi.fn();
    const session = user({ rootThreadId: "t1" });
    const ok = recordCredentialsStart(
      {
        store: { append },
        repo: { find: () => ({ session }) as never, rootTurnIds: () => ["turn1"] },
      },
      "s1",
      record,
    );
    expect(ok).toBe(true);
    const [event] = append.mock.calls[0]?.[0] ?? [];
    expect(event.type).toBe("agent.item.completed");
    expect(event.payload.item).toMatchObject({ code: HARDEN_PROD_PREVIEW_NOTICE, data: record });
    expect(JSON.stringify(event)).not.toMatch(/token|password/i);
  });

  it("can't be written without a turn, so the start is refused", () => {
    const append = vi.fn();
    const ok = recordCredentialsStart(
      {
        store: { append },
        repo: {
          find: () => ({ session: user({ rootThreadId: "t1" }) }) as never,
          rootTurnIds: () => [],
        },
      },
      "s1",
      record,
    );
    expect(ok).toBe(false);
    expect(append).not.toHaveBeenCalled();
  });
});

describe("the watchdog in a preview", () => {
  it("does nothing in a server that isn't a preview", () => {
    expect(hardenPreviewWatchdog(async () => {}, {})).toBe(false);
  });

  it("shuts the preview down when the app that started it is gone", async () => {
    let alive = true;
    let tick: () => void = () => {};
    const close = vi.fn(async () => {});
    const exit = vi.fn();
    const watching = hardenPreviewWatchdog(
      close,
      { CODEHARDEN_PREVIEW_PARENT: "4242" },
      {
        alive: () => alive,
        started: () => "Mon Dec  1 10:00:00 2026",
        every: (fn) => {
          tick = fn;
          return {};
        },
        exit,
      },
    );
    expect(watching).toBe(true);
    tick();
    expect(close).not.toHaveBeenCalled();
    alive = false;
    tick();
    tick();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("also when the id now names another process", async () => {
    let started = "first";
    let tick: () => void = () => {};
    const exit = vi.fn();
    hardenPreviewWatchdog(
      async () => {},
      { CODEHARDEN_PREVIEW_PARENT: "4242" },
      {
        alive: () => true,
        started: () => started,
        every: (fn) => {
          tick = fn;
          return {};
        },
        exit,
      },
    );
    started = "second";
    tick();
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
  });
});

describe("the log another device may read", () => {
  it("never keeps the preview's install token", () => {
    expect(maskTokens("Open: http://127.0.0.1:43300/?token=dfedcbb26e56431c")).toBe(
      "Open: http://127.0.0.1:43300/?token=[hidden]",
    );
    expect(maskTokens("a?x=1&token=abc def")).toBe("a?x=1&token=[hidden] def");
    expect(maskTokens("is running at http://127.0.0.1:43300")).toBe(
      "is running at http://127.0.0.1:43300",
    );
  });
});

describe("what changed on the branch", () => {
  it("lists a renamed file under its old name too (no rename detection)", async () => {
    const calls: string[][] = [];
    const exec = (async (_c: string, args: string[]) => {
      calls.push(args);
      const out = (stdout: string) => ({
        code: 0,
        stdout,
        stderr: "",
        notFound: false,
        timedOut: false,
        path: "git",
      });
      if (args.includes("rev-parse")) return out(`${"a".repeat(40)}\n`);
      if (args.includes("harden...HEAD")) return out("scripts/harden/x.sh\0docs/x.sh\0");
      return out("");
    }) as never;
    const facts = await gitFacts(exec, "/w", "harden");
    expect(calls.filter((a) => a.includes("diff")).every((a) => a.includes("--no-renames"))).toBe(
      true,
    );
    expect(facts.changed).toEqual(["docs/x.sh", "scripts/harden/x.sh"]);
  });
});

describe("reading a copy back", () => {
  it("compares the default place and each backend's settings with what the preview reports", () => {
    const copied = {
      defaultBackend: "local",
      backends: { "vercel-sandbox": { enabled: true, monthlyCapUsd: 20 } },
    };
    const view = (enabled: boolean) => ({
      defaultBackend: "local",
      backends: [{ backend: "vercel-sandbox", settings: { enabled, monthlyCapUsd: 20 } }],
    });
    expect(sandboxesDifference(copied, view(true))).toBeNull();
    // A build that fell back to its defaults reports the backend off.
    expect(sandboxesDifference(copied, view(false))).toBe("backends.vercel-sandbox.enabled");
    expect(sandboxesDifference(copied, { ...view(true), defaultBackend: "docker" })).toBe(
      "defaultBackend",
    );
    // A backend this build doesn't have can't be compared.
    expect(sandboxesDifference(copied, { defaultBackend: "local", backends: [] })).toBeNull();
  });

  it("names the first value the preview reports differently", () => {
    expect(firstDifference({ a: 1, b: { c: true } }, { a: 1, b: { c: true }, d: 2 })).toBeNull();
    expect(firstDifference({ a: 1, b: { c: true } }, { a: 1, b: { c: false } })).toBe("b.c");
    // A key the build doesn't have any more is not a difference.
    expect(firstDifference({ gone: 1 }, {})).toBeNull();
    expect(firstDifference({ list: [1, 2] }, { list: [1] })).toBe("list");
  });
});
