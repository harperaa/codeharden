import { defaultSettings, type Settings, type UserInput } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CI_SETTLED_MS, CiPassed, type CiReads } from "../src/harden/ci-checks";
import { ciWakeOf, HardenCiWake } from "../src/harden/ci-wake";
import { wakeOnChecks } from "../src/harden/ci-wake-tool";
import type { ServerToolContext } from "../src/mcp/define";
import type { AppServices } from "../src/services/container";
import { FACTORY_STARTER } from "../src/services/factory/sessions";
import { PR_FEEDBACK_MAX_ROUNDS, PrFeedbackService } from "../src/services/sessions/pr-feedback";
import type { FakeCheck } from "./support/fake-github";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { inlineReader } from "./support/verification-env";

/** A session is woken when its pull request's checks finish (`harden/ci-wake.ts`). */

const P = "p-gh";
const BRANCH = "codeden/task-1";
const PM_WORK = { startedBy: { kind: "pm" as const, id: "pm-1" } };

let env: GithubEnv;
let settings: Settings;
let sent: Array<{ sessionId: string; input: UserInput }>;
let wake: HardenCiWake;
/** Upstream's own feedback, running beside it as in the app. */
let upstream: PrFeedbackService;

/** What GitHub reports on the head now, the CI list, and the clock the rule reads. */
let onHead: Checks;
let listed: string[] | null;
let required: string[];
let nowMs: number;

const VERIFICATION = "CodeHarden verification";

function reads(): CiReads {
  const github = {
    headChecks: async () => ({
      runs: onHead
        .filter((c) => c.name !== VERIFICATION)
        .map((c) => ({
          name: c.name,
          status: c.status.toLowerCase(),
          conclusion: c.conclusion?.toLowerCase() ?? null,
          app: "github-actions",
        })),
      statuses: onHead
        .filter((c) => c.name === VERIFICATION)
        .map((c) => ({ context: c.name, state: c.conclusion?.toLowerCase() ?? "pending" })),
    }),
    details: async () => ({ headSha: null }),
    requiredChecks: async () => required.map((context) => ({ context, appId: null })),
    mergedHeads: async () => [],
  } as unknown as CiReads["github"];
  return {
    github,
    workflows: inlineReader(),
    stored: () => listed && { names: listed, source: "person", confirmedAt: null },
    now: () => new Date(nowMs),
    log: () => undefined,
  };
}

/** Time passes and the wake looks again. */
const later = async (ms: number) => {
  nowMs += ms;
  await wake.tick();
};

beforeEach(() => {
  env = createGithubEnv();
  settings = defaultSettings();
  sent = [];
  onHead = [];
  listed = ["test"];
  required = [];
  nowMs = Date.parse("2026-12-30T10:00:00.000Z");
  const deps = {
    openPrs: () => env.service.data.prs(P, "open"),
    ci: new CiPassed(reads()),
    store: env.store,
    repo: env.repo,
    settings: () => settings,
    send: async (sessionId: string, input: UserInput) => {
      sent.push({ sessionId, input });
    },
  };
  upstream = new PrFeedbackService(deps);
  wake = new HardenCiWake(deps);
  upstream.start();
  wake.start();
});

afterEach(async () => {
  upstream.stop();
  wake.stop();
  await env.close();
});

const sync = async () => {
  await env.service.syncNow(P);
  await upstream.idle();
  await wake.idle();
};

type Checks = FakeCheck[];
const PASSED: Checks = [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const FAILED: Checks = [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }];
const LINT_RUNS: Checks = [{ name: "lint", status: "IN_PROGRESS", conclusion: null }];

const check = (name: string, conclusion: FakeCheck["conclusion"] = "SUCCESS"): FakeCheck => ({
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
});

const setChecks = async (headSha: string, checks: Checks) => {
  onHead = checks;
  env.gh.touch(1, (i) => {
    if (i.pr) Object.assign(i.pr, { headSha, checks });
  });
  await sync();
};

/** A session with an open pull request that was synced before its checks ran. */
async function withPr(patch: Parameters<GithubEnv["addSession"]>[0] = PM_WORK) {
  await sync();
  const session = env.addSession({ branch: BRANCH, ...patch });
  env.gh.addPr(BRANCH);
  await sync();
  return session;
}

const texts = () => sent.map((s) => s.input.text);

describe("checks that failed", () => {
  it("wake a session a project manager started, once per head", async () => {
    const session = await withPr();
    await setChecks("sha-2", FAILED);
    expect(sent.map((s) => s.sessionId)).toEqual([session.id]);
    expect(sent[0]?.input.from).toBe("codeden");
    expect(texts()[0]).toContain("CI failed on your pull request #1 (commit sha-2)");
    expect(texts()[0]).toContain("- test (failure)");

    // A re-run that fails again on the same commit says nothing new; the next commit does.
    await setChecks("sha-2", LINT_RUNS);
    await setChecks("sha-2", FAILED);
    expect(sent).toHaveLength(1);
    await setChecks("sha-3", FAILED);
    expect(sent).toHaveLength(2);
  });

  it("are told when every check has finished, so the list is complete", async () => {
    await withPr();
    await setChecks("sha-2", [...FAILED, ...LINT_RUNS]);
    expect(sent).toEqual([]);
    await setChecks("sha-2", [
      ...FAILED,
      { name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
    ]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("- lint (failure)");
  });

  it("are told when the pull request was first seen with them finished", async () => {
    // The first import is on GitHub's clock, so the pull request below counts as new.
    env.gh.addIssue({ title: "Before" });
    await sync();
    env.addSession({ branch: BRANCH, ...PM_WORK });
    env.gh.addPr(BRANCH, {}, { checks: FAILED });
    await sync();
    expect(texts()).toHaveLength(1);
  });

  it("reach a session the user started once, not once from each service", async () => {
    await withPr({});
    await setChecks("sha-2", FAILED);
    expect(sent).toHaveLength(1);
  });

  it(`stop after ${PR_FEEDBACK_MAX_ROUNDS} messages for one pull request`, async () => {
    await withPr();
    for (let n = 2; n < PR_FEEDBACK_MAX_ROUNDS + 5; n++) await setChecks(`sha-${n}`, FAILED);
    expect(sent).toHaveLength(PR_FEEDBACK_MAX_ROUNDS);
  });

  it("leave stopped, archived and factory sessions alone, and respect the user's switch", async () => {
    const session = await withPr();
    env.repo.update(session.id, (s) => ({ ...s, status: "stopped" }));
    await setChecks("sha-2", FAILED);
    env.repo.update(session.id, (s) => ({ ...s, status: "idle", archivedAt: s.createdAt }));
    await setChecks("sha-3", FAILED);
    env.repo.update(session.id, (s) => ({ ...s, archivedAt: null, startedBy: FACTORY_STARTER }));
    await setChecks("sha-4", FAILED);
    settings = { ...settings, sessions: { ...settings.sessions, prFeedback: false } };
    env.repo.update(session.id, (s) => ({ ...s, startedBy: { kind: "user" } }));
    await setChecks("sha-5", FAILED);
    expect(sent).toEqual([]);
  });
});

describe("checks that passed", () => {
  it("wake nobody who didn't ask", async () => {
    await withPr();
    await setChecks("sha-2", PASSED);
    expect(sent).toEqual([]);
  });

  it("wake a session that asked, once, also after a failure in between", async () => {
    const session = await withPr();
    wake.ask(session.id, 1, "session");
    await setChecks("sha-2", FAILED);
    await setChecks("sha-3", PASSED);
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain("CI passed on your pull request #1 (commit sha-3): all 1 checks");
    await setChecks("sha-4", PASSED);
    expect(sent).toHaveLength(2);
  });

  it("aren't believed while only the first job has reported, however long", async () => {
    const session = await withPr();
    listed = ["Detect changes", "test", "CI result"];
    wake.ask(session.id, 1, "session");
    await setChecks("sha-2", [check("Detect changes")]);
    await later(CI_SETTLED_MS * 10);
    expect(sent).toEqual([]);
    // One listed check is still missing.
    await setChecks("sha-2", [check("Detect changes"), check("test")]);
    await later(CI_SETTLED_MS * 10);
    expect(sent).toEqual([]);
    await setChecks("sha-2", [check("Detect changes"), check("test"), check("CI result")]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("all 3 checks");
  });

  it("wait for the checks the default branch requires when no list is stored", async () => {
    const session = await withPr();
    listed = null;
    required = ["CI result"];
    wake.ask(session.id, 1, "session");
    await setChecks("sha-2", PASSED);
    await later(CI_SETTLED_MS * 10);
    expect(sent).toEqual([]);
    await setChecks("sha-2", [...PASSED, check("CI result")]);
    expect(sent).toHaveLength(1);
  });

  it("without any list, count once the same result was read again later", async () => {
    const session = await withPr();
    listed = null;
    wake.ask(session.id, 1, "session");
    await setChecks("sha-2", [check("Detect changes")]);
    await later(CI_SETTLED_MS - 1);
    expect(sent).toEqual([]);
    // More checks appeared: the wait starts again with them.
    await setChecks("sha-2", [check("Detect changes"), check("test", null)]);
    await later(CI_SETTLED_MS);
    await setChecks("sha-2", [check("Detect changes"), check("test")]);
    expect(sent).toEqual([]);
    await later(CI_SETTLED_MS);
    expect(texts()[0]).toContain("all 2 checks");
    await later(CI_SETTLED_MS);
    expect(sent).toHaveLength(1);
  });
});

describe("verification's own status", () => {
  it("holds back neither a pass nor a failure while it is pending, and isn't counted", async () => {
    const session = await withPr();
    wake.ask(session.id, 1, "session");
    await setChecks("sha-2", [...FAILED, check(VERIFICATION, null)]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("CI failed");
    await setChecks("sha-3", [...PASSED, check(VERIFICATION, null)]);
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain("all 1 checks");
  });

  it("isn't a CI failure when it fails, in upstream's feedback either", async () => {
    // A session the user started hears from both services.
    const session = await withPr({});
    await setChecks("sha-2", [check("test", null), check(VERIFICATION, "FAILURE")]);
    await setChecks("sha-2", [...PASSED, check(VERIFICATION, "FAILURE")]);
    expect(sent).toEqual([]);
    // It didn't use up this head's one message either.
    await setChecks("sha-2", [...FAILED, check(VERIFICATION, "FAILURE")]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("- test (failure)");
    expect(texts()[0]).not.toContain(VERIFICATION);
    wake.ask(session.id, 1, "session");
    await setChecks("sha-3", [...PASSED, check(VERIFICATION, "FAILURE")]);
    expect(texts()[1]).toContain("CI passed");
  });
});

it("a failure doesn't wait for a listed check that never came", async () => {
  await withPr();
  listed = ["test", "CI result"];
  await setChecks("sha-2", FAILED);
  expect(texts()).toHaveLength(1);
});

describe("wake_on_checks", () => {
  function call(role: "agent" | "pm", sessionId: string | null, input: { sessionId?: string }) {
    const services = {
      db: env.db.db,
      store: env.store,
      sessionRepo: env.repo,
      github: env.service,
      settings: { get: () => settings },
    } as unknown as AppServices;
    ciWakeOf(services, new CiPassed(reads()));
    const ctx = {
      services,
      projectId: P,
      sessionId,
      role,
    } as unknown as ServerToolContext<"project">;
    return { services, answer: wakeOnChecks.handler(input, ctx) };
  }
  const asked = (id: string) => env.repo.find(id)?.startMeta?.hardenChecksAsked;

  it("notes who asked while the checks run, and answers at once when they are done", async () => {
    const session = await withPr();
    await setChecks("sha-2", LINT_RUNS);
    const own = call("agent", session.id, {});
    expect(await own.answer).toContain("End your turn now");
    expect(asked(session.id)).toEqual({ "1": "session" });
    expect(ciWakeOf(own.services)).toBeInstanceOf(HardenCiWake);
    await call("pm", "pm-1", { sessionId: session.id }).answer;
    expect(asked(session.id)).toEqual({ "1": "pm" });

    await setChecks("sha-2", PASSED);
    expect(texts()[0]).toContain("Your project manager asked");
    expect(await call("agent", session.id, {}).answer).toContain("already passed on sha-2");
    expect(asked(session.id)).toEqual({});
  });

  it("doesn't say passed before every listed check reported", async () => {
    const session = await withPr();
    listed = ["test", "CI result"];
    await setChecks("sha-2", [...PASSED, check(VERIFICATION, null)]);
    expect(await call("agent", session.id, {}).answer).toContain("End your turn now");
    await setChecks("sha-3", [...PASSED, check("CI result"), check(VERIFICATION, null)]);
    expect(sent).toHaveLength(1);
    expect(await call("agent", session.id, {}).answer).toContain("already passed on sha-3 (all 2)");
  });

  it("refuses another session, a stopped one and one with no pull request", async () => {
    const session = await withPr();
    const other = env.addSession({ branch: "codeden/other" });
    await expect(call("agent", other.id, { sessionId: session.id }).answer).rejects.toThrow(
      "your own session",
    );
    await expect(call("agent", other.id, {}).answer).rejects.toThrow("no open pull request");
    await expect(call("pm", "pm-1", {}).answer).rejects.toThrow("sessionId");
    env.repo.update(session.id, (s) => ({ ...s, status: "stopped" }));
    await expect(call("agent", session.id, {}).answer).rejects.toThrow("stopped");
  });
});
