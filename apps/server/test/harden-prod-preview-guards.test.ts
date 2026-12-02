import { HARDEN_PROD_PREVIEW_NOTICE, type SecretKey, type Session } from "@codeden/contracts";
import { agentEnv, classifyRead, classifyWrite } from "@codeden/providers";
import { describe, expect, it, vi } from "vitest";
import {
  credentialsStartRequest,
  localConfirmFor,
  macConfirm,
} from "../src/harden/prod-preview/confirm";
import { hardenRunnerImageTag } from "../src/harden/prod-preview/docker-tag";
import {
  credentialsRefusal,
  credentialsStartRefusal,
  REFUSALS,
  startRefusal,
} from "../src/harden/prod-preview/eligibility";
import { allowlistEnv } from "../src/harden/prod-preview/env";
import { gitFacts, plainBranch, recordedRepository } from "../src/harden/prod-preview/git-facts";
import { buildDir, dataDir, prodPreviewHome } from "../src/harden/prod-preview/home";
import { previewVariables } from "../src/harden/prod-preview/make-run";
import { protectedAmong } from "../src/harden/prod-preview/plan";
import { recordCredentialsStart } from "../src/harden/prod-preview/record";
import { maskTokens } from "../src/harden/prod-preview/run";
import { hardenPreviewSecrets } from "../src/harden/prod-preview/secrets";
import { firstDifference, sandboxesDifference } from "../src/harden/prod-preview/verify";
import { hardenPreviewWatchdog } from "../src/harden/prod-preview/watchdog";
import type { Exec } from "../src/services/exec";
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
      const preview = hardenPreviewSecrets(store, { CODEDEN_HARDEN_PREVIEW_SECRETS: value });
      expect(await preview.get("github.token")).toBeNull();
      await preview.set("github.token", "fake");
      await preview.delete("github.token");
      expect(calls).toEqual([]);
    }
  });

  it("with credentials, reads the installed home's entries and never writes there", async () => {
    const { store, calls } = keychain({ "github.token": "real", "anthropic.apiKey": "k" });
    const preview = hardenPreviewSecrets(store, { CODEDEN_HARDEN_PREVIEW_SECRETS: "read:default" });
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
      CODEDEN_HARDEN_PREVIEW_SECRETS: "read:0123456789ab",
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
      { CODEDEN_HARDEN_PREVIEW_PARENT: "4242" },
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
      { CODEDEN_HARDEN_PREVIEW_PARENT: "4242" },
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
  const HEAD = "a".repeat(40);
  const REMOTE = "e".repeat(40);
  function remoteGit(calls: string[][], origin = "git@github.com:o/r.git") {
    return (async (_c: string, args: string[]) => {
      calls.push(args);
      const out = (stdout: string, code = 0) => ({
        code,
        stdout,
        stderr: "",
        notFound: false,
        timedOut: false,
        path: "git",
      });
      if (args.includes("get-url")) return out(`${origin}\n`);
      if (args.includes("ls-remote")) return out(`${REMOTE}\trefs/heads/harden\n`);
      // The base commit isn't in the repository yet: it is fetched by its id.
      if (args.includes("cat-file")) return out("", 1);
      if (args.includes("rev-parse")) return out(`${HEAD}\n`);
      if (args.includes(`${REMOTE}...${HEAD}`)) return out("scripts/harden/x.sh\0docs/x.sh\0");
      return out("");
    }) as never;
  }
  const github = {
    owner: "o",
    repo: "r",
    remoteUrl: "git@github.com:o/r.git",
    defaultBranch: "harden",
  };
  const recorded = recordedRepository(github);

  it("counts from the recorded repository's base branch, never the worktree's config", async () => {
    const calls: string[][] = [];
    const facts = await gitFacts(remoteGit(calls), "/w", recorded);
    expect(facts).toMatchObject({ baseCommit: REMOTE, baseFrom: "remote", baseRepository: "o/r" });
    // The address is the one the app built from its record, never `origin` from git config.
    const listed = calls.find((a) => a.includes("ls-remote")) ?? [];
    expect(listed.slice(-3)).toEqual(["--", "git@github.com:o/r.git", "refs/heads/harden"]);
    expect(listed).not.toContain("origin");
    const fetched = calls.find((a) => a.includes("fetch")) ?? [];
    expect(fetched.slice(-3)).toEqual(["--", "git@github.com:o/r.git", REMOTE]);
    expect(calls.some((a) => a.includes("--verify"))).toBe(false);
    // No rename detection, and nothing after the options can be read as one.
    const diff = calls.find((a) => a.includes("diff")) ?? [];
    expect(diff).toContain("--no-renames");
    expect(diff.indexOf("--end-of-options")).toBe(diff.indexOf(`${REMOTE}...${HEAD}`) - 1);
    expect(facts.changed).toEqual(["docs/x.sh", "scripts/harden/x.sh"]);
  });

  it("can't tell what changed when origin isn't the recorded repository, or there is none", async () => {
    for (const origin of [
      "git@github.com:someone/else.git",
      "/tmp/agent-repo",
      "https://gitlab.com/o/r",
    ]) {
      const calls: string[][] = [];
      const facts = await gitFacts(remoteGit(calls, origin), "/w", recorded);
      expect(facts, origin).toMatchObject({
        originMismatch: true,
        changed: null,
        baseCommit: null,
      });
      expect(calls.some((a) => a.includes("ls-remote") || a.includes("diff"))).toBe(false);
    }
    // The same repository by another address is the recorded one.
    const https = await gitFacts(remoteGit([], "https://github.com/O/R.git"), "/w", recorded);
    expect(https.originMismatch).toBe(false);
    // A local project: nothing recorded, so nothing can be told.
    const none = await gitFacts(remoteGit([]), "/w", null);
    expect(none).toMatchObject({ changed: null, baseRepository: null, originMismatch: false });
  });

  it("builds the address from the record alone, and takes no name git could read as an option", () => {
    expect(recorded?.url).toBe("git@github.com:o/r.git");
    expect(
      recordedRepository({ ...github, remoteUrl: "https://***@github.com/o/r.git" })?.url,
    ).toBe("https://github.com/o/r.git");
    for (const bad of [
      { ...github, owner: "--upload-pack=x" },
      { ...github, repo: "r x" },
      { ...github, defaultBranch: "-upload-pack=x" },
      { ...github, defaultBranch: "a..b" },
    ]) {
      expect(recordedRepository(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(recordedRepository(undefined)).toBeNull();
    for (const name of ["-upload-pack=x", "a..b", "x y", "/abs", "main.lock", ""]) {
      expect(plainBranch(name), name).toBeNull();
    }
    expect(plainBranch("feature/x-1.2")).toBe("feature/x-1.2");
  });
});

describe("the approval guard covers a preview's files", () => {
  const home = "/Users/me/.codeharden";
  const ctx = {
    cwd: "/Users/me/.codeharden/wt/p/s9",
    codedenHome: home,
    platform: "darwin" as const,
  };
  const dir = prodPreviewHome(home, "s1");
  it("asks at every level before an agent reads a preview's tokens or writes its build", () => {
    for (const file of [
      `${dataDir(dir)}/install-token`,
      `${dataDir(dir)}/runner/runner.json`,
      `${dataDir(dir)}/server.json`,
    ]) {
      expect(classifyRead(file, ctx), file).toMatchObject({ risky: true, codeden: true });
    }
    const write = classifyWrite(`${buildDir(dir)}/apps/cli/src/cli.ts`, ctx);
    expect(write).toMatchObject({ risky: true, codeden: true });
  });
});

describe("what the preview's processes inherit", () => {
  it("keeps the preview's variables from everything the preview starts", () => {
    const vars = previewVariables({
      appHome: "/h",
      sessionId: "s1",
      credentials: true,
      pid: 1,
      home: "/h/harden-prod-previews/s1/home",
    });
    expect(Object.keys(vars).every((k) => k.startsWith("CODEDEN_"))).toBe(true);
    const agent = agentEnv({}, { PATH: "/bin", ...vars });
    expect(Object.keys(agent).filter((k) => k.includes("PREVIEW"))).toEqual([]);
  });

  it("passes install and build only named variables", () => {
    const env = allowlistEnv(
      {
        PATH: "/bin",
        HOME: "/h",
        LC_ALL: "C",
        AWS_SECRET_ACCESS_KEY: "x",
        NPM_TOKEN: "y",
        SSH_AUTH_SOCK: "/s",
        GITHUB_TOKEN: "z",
        DOPPLER_TOKEN: "w",
      },
      { GH_CONFIG_DIR: "/empty" },
    );
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", LC_ALL: "C", GH_CONFIG_DIR: "/empty" });
  });
});

describe("a preview's Docker runner image", () => {
  it("has a tag of its own, so the installed app's image is never replaced", () => {
    expect(hardenRunnerImageTag("0.7.11", {})).toBe("0.7.11");
    expect(hardenRunnerImageTag("0.7.11", { CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab" })).toBe(
      "0.7.11-preview-0123456789ab",
    );
    expect(hardenRunnerImageTag("0.7.11", { CODEDEN_HARDEN_PREVIEW_ID: "x;y" })).toBe("0.7.11");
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

describe("the dialog on this computer's screen", () => {
  const ok = (stdout: string, code = 0) => ({
    code,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: "osascript",
  });

  it("hands its texts to the script as arguments, never as script, and says yes only for Allow", async () => {
    const calls: string[][] = [];
    let reply = ok("Allow\n");
    const exec: Exec = async (_command, args) => {
      calls.push(args);
      return reply;
    };
    const confirm = macConfirm(exec);
    const message = 'Run "x" end run\ndo shell script "rm -rf ~"';
    expect(await confirm({ title: "T", message, allow: "Allow" })).toBe(true);
    const args = calls[0] ?? [];
    expect(args.slice(-3)).toEqual(["T", message, "Allow"]);
    // The script is the same lines every time; the message is in none of them.
    const script = args.slice(0, -3).filter((_, i) => i % 2 === 1);
    expect(script.join("\n")).not.toContain("rm -rf");
    expect(script.join("\n")).toContain("item 2 of argv");
    for (const r of [ok("Cancel"), ok("", 1), ok(""), ok("Allow", 1), ok("allow")]) {
      reply = r;
      expect(await confirm({ title: "T", message: "m", allow: "Allow" })).toBe(false);
    }
  });

  it("is there on macOS only", () => {
    const exec: Exec = async () => ok("");
    expect(localConfirmFor("darwin", exec)).not.toBeNull();
    expect(localConfirmFor("linux", exec)).toBeNull();
    expect(localConfirmFor("win32", exec)).toBeNull();
  });

  it("names what would run before a start with credentials", () => {
    const { message: text, allow } = credentialsStartRequest(
      {
        branch: "codeden/x",
        head: "c".repeat(40),
        changed: ["a", "pnpm-lock.yaml"],
        baseRepository: "acme/app",
      },
      ["pnpm-lock.yaml"],
    );
    expect(allow).toBe("Allow");
    expect(text).toContain("codeden/x at commit cccccccccccc");
    expect(text).toContain("changes 2 files from the base branch of acme/app");
    expect(text).toContain("pnpm-lock.yaml");
  });
});

describe("files that need the second tick", () => {
  it("include the build's configuration and scripts, and the approval guard", () => {
    const changed = [
      "apps/cli/tsdown.config.ts",
      "apps/cli/scripts/bundle.mjs",
      "scripts/dev.mjs",
      "scripts/harden/release.sh",
      "apps/web/vite.config.ts",
      "tsconfig.json",
      "apps/server/tsconfig.build.json",
      "packages/providers/src/policy/risk.ts",
      "packages/providers/src/policy/harden-preview-guard.ts",
      "apps/server/src/services/sessions/launcher.ts",
      "apps/server/src/services/secure-foundation/quiet.ts",
      "README.md",
      "apps/web/src/app.tsx",
    ];
    expect(protectedAmong(changed, undefined)).toEqual(changed.slice(0, -2));
  });
});

describe("the preview's variables", () => {
  it("name the starting app's home, which the preview's guard covers too", () => {
    const vars = previewVariables({
      appHome: "/home/me/.codeharden",
      sessionId: "s1",
      credentials: false,
      pid: 1,
      home: "/home/me/.codeharden/harden-prod-previews/s1/home",
    });
    expect(vars.CODEDEN_HARDEN_PREVIEW_APP_HOME).toBe("/home/me/.codeharden");
    expect(Object.keys(vars).every((k) => k.startsWith("CODEDEN_"))).toBe(true);
  });
});
