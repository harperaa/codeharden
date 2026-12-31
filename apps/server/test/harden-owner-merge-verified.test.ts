import {
  agentEventToNewEvent,
  type VerificationCause,
  type VerificationCheckName,
  type VerificationCheckResult,
} from "@codeden/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setMergeCi } from "../src/harden/owner-grants/merge-ci";
import { ownerReleasesOf } from "../src/harden/owner-grants/releases";
import { mergeGate } from "../src/harden/verification/merge-gate";
import { verificationOf } from "../src/harden/verification/routes";
import type { VerificationService } from "../src/harden/verification/service";
import { createOwnerEnv, type OwnerEnv } from "./support/owner-env";
import { inlineReader } from "./support/verification-env";
import { vCheck, vFinished, vStarted } from "./support/verification-fixtures";

/**
 * A manager's merge while verification is on: it waits for a pass on the exact head, and only a
 * verification that couldn't finish may be overridden, with an independent review and a reason
 * the record keeps. And who asked for a release.
 */

let env: OwnerEnv;
let service: VerificationService;
const HEAD = "a1".repeat(20);
const OTHER = "b2".repeat(20);
/** Whether the project is in verification mode. */
let active = true;

beforeAll(async () => {
  env = await createOwnerEnv();
  service = verificationOf(env.s);
  // The record is written by the tests alone: no run starts by itself.
  service.modeActive = () => active;
  service.consider = async () => undefined;
  setMergeCi(env.s, {
    github: {
      headChecks: async () => ({
        runs: [
          {
            name: "CI result",
            status: "completed",
            conclusion: "success",
            app: "github-actions",
          },
        ],
        statuses: [],
      }),
      details: async () => ({ headSha: null }),
      requiredChecks: async () => [],
      mergedHeads: async () => [],
    } as never,
    workflows: inlineReader(),
    stored: () => ({ names: ["CI result"], source: "person", confirmedAt: null }),
    now: () => new Date(),
    log: () => undefined,
  });
});
afterAll(() => env.close());
beforeEach(() => {
  active = true;
  const { ownerGrants } = env.s.orchestration;
  for (const g of ownerGrants.live()) ownerGrants.end(g.id, "user");
  for (const i of env.told()) env.s.inbox.close(i, "resolved", null);
  env.wakes("orc");
  env.wakes("pm");
});

const PASSED = { name: "CI result", status: "COMPLETED", conclusion: "SUCCESS" } as const;
const PENDING = {
  name: "CodeHarden verification",
  status: "IN_PROGRESS",
  conclusion: null,
} as const;
const open = (checks: unknown[] = [PASSED]) =>
  env.gh.addPr("feature", {}, {
    headSha: HEAD,
    checks,
    files: [{ filename: "src/list.ts", status: "modified", additions: 3, deletions: 1 }],
  } as never).number;
const isMerged = (number: number) => env.gh.issues.get(number)?.pr?.merged;
const merge = (number: number, rest: Record<string, unknown> = {}, who = "pm") =>
  env.call(who, "merge_pull_request", { number, head: HEAD, ...rest });

let ids = 0;
/** A run on a head, with its checks, ended as `state` (null: still running). */
function run(
  number: number,
  state: Parameters<typeof vFinished>[1] | null,
  opts: {
    head?: string;
    checks?: Pick<VerificationCheckResult, "check" | "state" | "cause">[];
    minutesAgo?: number;
    outside?: boolean;
  } = {},
) {
  ids += 1;
  const id = `run-${ids}`;
  const at = new Date(Date.now() - (opts.minutesAgo ?? 5) * 60_000).toISOString();
  const on = { projectId: env.projectId, prNumber: number, headSha: opts.head ?? HEAD };
  const started = vStarted({ id, ...on, startedAt: at, outside: opts.outside ?? false });
  const { db } = service;
  db.append({ projectId: env.projectId, at, kind: "run.started", payload: started });
  for (const [i, c] of (opts.checks ?? []).entries()) {
    const payload = vCheck({ id: `${id}-${i}`, runId: id, ...on, ...c, finishedAt: at });
    db.append({ projectId: env.projectId, at, kind: "check.finished", payload });
  }
  const end = (how: Parameters<typeof vFinished>[1]) => {
    const payload = vFinished(started, how, at);
    db.append({ projectId: env.projectId, at, kind: "run.finished", payload });
  };
  if (state) end(state);
  return end;
}
const STALLED = { check: "review", state: "fail", cause: "reviewer_stalled" } as const;
const overrides = (number: number) =>
  service.db
    .records({ projectId: env.projectId, kinds: ["override.recorded"] })
    .flatMap((r) => (r.kind === "override.recorded" ? [r.payload] : []))
    .filter((o) => o.prNumber === number);

/** The worker's last message, its turn over or not. */
function workerSays(text: string, status: "idle" | "running" = "idle") {
  ids += 1;
  env.s.store.append([
    agentEventToNewEvent("worker", {
      type: "item.completed",
      threadId: "t",
      turnId: "u",
      item: { id: `say-${ids}`, kind: "assistant_message", status: "completed", text },
    } as never),
  ]);
  env.s.sessionRepo.update("worker", (s) => ({ ...s, status }));
}
const WHY = "The reviewer stalled twice and the fix is urgent";
const past = (reviewSessionId?: string) => ({
  verificationOverride: { reason: WHY, ...(reviewSessionId ? { reviewSessionId } : {}) },
});

describe("a manager's merge while verification is on", () => {
  it("waits for a pass on exactly this head", async () => {
    env.granted("pm", ["merge"]);
    const number = open([PASSED, PENDING]);
    expect((await merge(number)).text).toMatch(/hasn't been verified yet/);
    run(number, "passed", { head: OTHER });
    expect((await merge(number)).text).toMatch(/hasn't been verified yet/);
    const end = run(number, null);
    expect((await merge(number, past("worker"))).text).toMatch(/still running/);
    expect(isMerged(number)).toBe(false);
    end("passed");
    const res = await merge(number);
    expect(res.isError, res.text).toBe(false);
    expect(isMerged(number)).toBe(true);
    expect(overrides(number)).toEqual([]);
  });

  it("doesn't wait while verification is off", async () => {
    active = false;
    env.granted("pm", ["merge"]);
    // A status left pending from before it was switched off is no check to wait for.
    const number = open([PASSED, PENDING]);
    expect((await merge(number)).isError).toBe(false);
    expect(env.told()[0]?.body).toContain("Verification is off.");
  });

  const own = (conclusion: string) => ({ ...PENDING, status: "COMPLETED", conclusion });

  it("doesn't take “not verified” for a failed check, and still asks for the review", async () => {
    env.granted("pm", ["merge"]);
    workerSays(`APPROVED ${HEAD}`);
    const number = open([PASSED, own("ERROR")]);
    run(number, "not_verified", { checks: [STALLED] });
    expect((await merge(number)).text).toMatch(/verificationOverride/);
    const res = await merge(number, past("worker"));
    expect(res.isError, res.text).toBe(false);
    expect(overrides(number)).toHaveLength(1);
  });

  it("stays away from a head whose verification failed, also once it is off", async () => {
    active = false;
    env.granted("pm", ["merge"]);
    const failed = open([PASSED, own("FAILURE")]);
    expect((await merge(failed)).text).toMatch(/verification failed on this head/);
    expect(isMerged(failed)).toBe(false);
    // Switched off before it had an answer.
    expect((await merge(open([PASSED, own("ERROR")]))).isError).toBe(false);
  });

  it("never merges past what verification found, whatever is claimed", async () => {
    env.granted("pm", ["merge"]);
    workerSays(`Fine\nAPPROVED ${HEAD}`);
    const number = open();
    const found = { check: "security", state: "fail", cause: "defect" } as const;
    run(number, "needs_person", { checks: [STALLED, found] });
    const res = await merge(number, past("worker"));
    expect(res.text).toMatch(/verification found something/);
    expect(isMerged(number)).toBe(false);
    expect(overrides(number)).toEqual([]);
  });

  it("goes past a verification that couldn't finish with a review and a reason, on record", async () => {
    const grantId = env.granted("pm", ["merge"]);
    // Its own status stays pending for good then, and doesn't stand in the way.
    const number = open([PASSED, PENDING]);
    run(number, "needs_person", { checks: [STALLED] });
    expect((await merge(number)).text).toMatch(/verificationOverride/);
    expect((await merge(number, past())).text).toMatch(/no independent review/);
    workerSays("Looks good to me");
    expect((await merge(number, past("worker"))).text).toMatch(/didn't approve this head/);
    workerSays(`APPROVED ${OTHER}`);
    expect((await merge(number, past("worker"))).text).toMatch(/didn't approve this head/);
    workerSays(`Read it all.\nAPPROVED ${HEAD}`, "running");
    expect((await merge(number, past("worker"))).text).toMatch(/still working/);
    expect((await merge(number, past("pm"))).isError).toBe(true);
    expect((await merge(number, past("worker"), "worker")).isError).toBe(true);
    expect(isMerged(number)).toBe(false);

    workerSays(`Read it all.\nAPPROVED ${HEAD}`);
    const res = await merge(number, past("worker"));
    expect(res.isError, res.text).toBe(false);
    expect(isMerged(number)).toBe(true);
    await new Promise((done) => setImmediate(done));
    expect(overrides(number)).toMatchObject([
      {
        kind: "merged_unverified",
        headSha: HEAD,
        reason: expect.stringContaining(WHY),
        through: { role: "pm", sessionId: "pm", grantId },
      },
    ]);
    expect(env.told()[0]?.body).toContain("Merged without a passed verification");
    expect(env.told()[0]?.body).toContain(WHY);
  });

  it("takes no review from the session that made the pull request", async () => {
    env.granted("pm", ["merge"]);
    const number = open();
    run(number, "needs_person", { checks: [STALLED] });
    workerSays(`APPROVED ${HEAD}`);
    const { branch } = env.s.sessionRepo.get("worker");
    const head = env.gh.issues.get(number)?.pr?.head ?? null;
    env.s.sessionRepo.update("worker", (s) => ({ ...s, branch: head }));
    expect((await merge(number, past("worker"))).text).toMatch(/isn't an independent one/);
    expect(isMerged(number)).toBe(false);
    env.s.sessionRepo.update("worker", (s) => ({ ...s, branch }));
  });

  it("goes past protected areas only on the owner's words for them, with a review", async () => {
    workerSays(`Read it all.\nAPPROVED ${HEAD}`);
    const number = open([PASSED, PENDING]);
    const areas = { check: "protected_paths", state: "fail", cause: "protected_path" } as const;
    run(number, "needs_person", { checks: [areas] });
    env.granted("pm", ["merge"]);
    const refused = await merge(number, past("worker"));
    // It says what stands in the way, which words are missing, and one question for all of it.
    expect(refused.text).toMatch(/stopped before its review\. It changes protected areas/);
    expect(refused.text).toMatch(/doesn't cover protected areas/);
    expect(refused.text).toContain("“May I merge it and change the protected files?”");
    // A rerun that broke off doesn't make the protected areas go away.
    run(number, "error");
    expect((await merge(number, past("worker"))).text).toMatch(/doesn't cover protected areas/);
    expect(isMerged(number)).toBe(false);

    const grantId = env.granted("pm", ["merge", "protected_areas"]);
    expect((await merge(number)).text).toMatch(/verificationOverride/);
    expect((await merge(number, past())).text).toMatch(/no independent review/);
    const res = await merge(number, past("worker"));
    expect(res.isError, res.text).toBe(false);
    await new Promise((done) => setImmediate(done));
    expect(overrides(number)).toMatchObject([
      {
        kind: "merged_unverified",
        reason: expect.stringMatching(/protected/),
        through: { grantId },
      },
    ]);
  });

  it("takes only a sandboxed review for an outside pull request", async () => {
    workerSays(`APPROVED ${HEAD}`);
    env.granted("pm", ["merge"]);
    const number = open();
    const checks = [{ check: "review", state: "fail", cause: "no_safe_place" }] as const;
    run(number, "needs_person", { checks: [...checks], outside: true });
    expect((await merge(number)).text).toMatch(/a finished session in a sandbox/);
    expect((await merge(number, past("worker"))).text).toMatch(/isn't in one/);
    expect(isMerged(number)).toBe(false);
    const { inSandbox } = service;
    service.inSandbox = () => true;
    try {
      const res = await merge(number, past("worker"));
      expect(res.isError, res.text).toBe(false);
    } finally {
      service.inSandbox = inSandbox;
    }
  });
});

describe("what the gate reads from the record", () => {
  const read = (number: number, factory: Parameters<typeof mergeGate>[2] = null) =>
    mergeGate(service, { projectId: env.projectId, number, head: HEAD, now: new Date() }, factory);
  const gate = (...args: Parameters<typeof read>) => read(...args).state;

  // Every cause a check can fail for: a new one doesn't compile until it is judged here too.
  const CAUSES: Record<VerificationCause, [VerificationCheckName, "never" | "review" | "areas"]> = {
    protected_path: ["protected_paths", "areas"],
    oversize: ["size", "never"],
    reviewer_stalled: ["review", "review"],
    provider_unavailable: ["review", "review"],
    github_error: ["ci", "review"],
    ci_not_started: ["ci", "review"],
    ci_stuck: ["ci", "review"],
    ci_unconfirmed: ["ci", "review"],
    no_safe_place: ["review", "review"],
    missing_test_results: ["test_results", "never"],
    missing_ui_evidence: ["ui_evidence", "never"],
    type_error: ["ci", "never"],
    lint: ["ci", "never"],
    test_failure: ["local_tests", "never"],
    build: ["ci", "never"],
    ci_other: ["ci", "never"],
    criterion_unmet: ["review", "never"],
    vision: ["review", "never"],
    missing_tests: ["tests", "never"],
    security_concern: ["security", "never"],
    vulnerable_dependency: ["security", "never"],
    defect: ["review", "never"],
    docs_mismatch: ["review", "never"],
    conflict: ["ci", "never"],
    other: ["review", "never"],
  };
  let next = 1000;
  it.each(Object.entries(CAUSES))("knows what %s means for a merge", (cause, [check, past]) => {
    const failed = { check, state: "fail", cause: cause as VerificationCause } as const;
    for (const state of ["needs_person", "failed", "not_verified"] as const) {
      next += 1;
      run(next, state, { checks: [failed] });
      const now = read(next);
      expect(now.state).toBe(past === "never" ? "wait" : "broken");
      if (now.state === "broken") {
        expect(now.needs).toEqual(past === "areas" ? ["protected_areas"] : []);
      }
      // What it found isn't forgotten when a later run on this head ends early.
      if (past === "never") {
        run(next, "needs_person", { checks: [STALLED] });
        expect(gate(next)).toBe("wait");
      }
    }
  });

  it("tells the manager how to settle a pull request over the size limit", () => {
    const size = { check: "size", state: "fail", cause: "oversize" } as const;
    run(910, "needs_person", { checks: [size] });
    expect(read(910)).toMatchObject({
      why: expect.stringMatching(/split.*allow_large_pull_request/),
    });
    // Once a run judged the size as fine, it no longer holds the merge.
    run(910, "needs_person", { checks: [{ ...size, state: "pass", cause: null }, STALLED] });
    expect(gate(910)).toBe("broken");
  });

  it("is broken past the time limit, and after errors that were tried again", () => {
    run(901, null, { minutesAgo: 119 });
    expect(gate(901)).toBe("wait");
    run(902, null, { minutesAgo: 121 });
    expect(gate(902)).toBe("broken");
    run(903, "error");
    expect(gate(903)).toBe("wait");
    run(903, "error");
    run(903, "error");
    expect(gate(903)).toBe("broken");
  });

  it("keeps what an earlier run found until a later one completes that same check", () => {
    const found = { check: "security", state: "fail", cause: "security_concern" } as const;
    const passed = { check: "security", state: "pass", cause: null } as const;
    run(920, "failed", { checks: [found], minutesAgo: 125 });
    const end = run(920, null, { minutesAgo: 1 });
    expect(read(920)).toMatchObject({ why: expect.stringMatching(/still running \(1 of/) });
    end("needs_person");
    expect(read(920)).toMatchObject({ why: expect.stringMatching(/found something/) });
    run(920, "needs_person", { checks: [STALLED] });
    expect(read(920)).toMatchObject({ why: expect.stringMatching(/found something/) });
    run(920, "needs_person", { checks: [passed, STALLED], minutesAgo: 0 });
    expect(gate(920)).toBe("broken");
    // The same past the time limit of the run that is running.
    run(922, "failed", { checks: [found], minutesAgo: 300 });
    run(922, null, { minutesAgo: 121 });
    expect(read(922)).toMatchObject({ why: expect.stringMatching(/found something/) });
  });

  it("times the run that is running, not the first one on the head", () => {
    run(921, "needs_person", { checks: [STALLED], minutesAgo: 300 });
    run(921, null, { minutesAgo: 10 });
    expect(gate(921)).toBe("wait");
  });

  it("waits for a person when no check says why", () => {
    run(904, "needs_person");
    expect(gate(904)).toBe("wait");
    run(905, "failed", { checks: [{ check: "ci", state: "fail", cause: "test_failure" }] });
    expect(gate(905)).toBe("wait");
  });

  it("takes a factory item by the factory's own checks, on this head", () => {
    const item = (state: string) => ({ checks: [{ name: "ci", state }] }) as never;
    expect(gate(906, { item: item("pass"), verdictHead: HEAD })).toBe("open");
    expect(gate(906, { item: item("pass"), verdictHead: OTHER })).toBe("wait");
    expect(gate(906, { item: item("fail"), verdictHead: HEAD })).toBe("wait");
  });

  it("lets the owner's words for protected areas settle a factory item that stopped there", () => {
    const item = (review: string, security = "pending") =>
      ({
        checks: [
          { name: "protected_paths", state: "fail", detail: "paths: LICENSE" },
          { name: "review", state: review },
          { name: "security", state: security },
        ],
      }) as never;
    const areas = { state: "broken", needs: ["protected_areas"] };
    expect(read(907, { item: item("pending"), verdictHead: null })).toMatchObject({
      ...areas,
      reviewed: false,
    });
    expect(read(907, { item: item("pass"), verdictHead: HEAD })).toMatchObject({
      ...areas,
      reviewed: true,
    });
    expect(gate(907, { item: item("fail"), verdictHead: HEAD })).toBe("wait");
    expect(gate(907, { item: item("pass", "fail"), verdictHead: HEAD })).toBe("wait");
  });
});

describe("the audit command while verification is on", () => {
  const audit = (command: string | null) => ({
    action: "factory.settings",
    change: { tuning: { auditCommand: command } },
  });
  const now = () => env.s.factory.ctx.store.loopOrNew(env.projectId).tuning.auditCommand;
  const says = (text: string, command: string | null) => {
    env.ownerSays("pm", text);
    return env.call("pm", "owner_change", { ...audit(command), instruction: text });
  };

  it("is changed or removed only on words that name it; a first one is just a setting", async () => {
    const release = "release codeharden when ready";
    const first = await says(release, "pnpm audit");
    expect(first.isError, first.text).toBe(false);
    for (const command of [null, "true"]) {
      const res = await says(release, command);
      expect(res.text).toMatch(/don't name the audit command.*“May I change the audit command\?”/);
    }
    expect(now()).toBe("pnpm audit");
    active = false;
    expect((await says(release, "pnpm audit --prod")).isError).toBe(false);
    active = true;
    const res = await says("Remove the audit command", null);
    expect(res.isError, res.text).toBe(false);
    expect(now()).toBeNull();
  });
});

describe("the verification switch", () => {
  const off = { action: "verification.settings", change: { mode: false } };
  it("goes off only on words that name it, and says on whose", async () => {
    // Nobody ever chose: it is on by default, and that needs the words too.
    expect(service.modeView(env.projectId)).toMatchObject({ mode: true, chosen: false });
    env.granted("pm", ["merge", "settings"]);
    expect((await env.call("pm", "owner_change", off)).text).toMatch(/verification off/);
    expect((await env.call("worker", "owner_change", off)).isError).toBe(true);
    expect(service.modeView(env.projectId)).toMatchObject({ mode: true, chosen: false });
    const words = "Turn verification off for this project";
    env.ownerSays("pm", words);
    const res = await env.call("pm", "owner_change", { ...off, instruction: words });
    expect(res.isError, res.text).toBe(false);
    // Kept as the owner's choice, not as the default.
    expect(service.modeView(env.projectId)).toMatchObject({ mode: false, chosen: true });
    const changed = service.db.records({ projectId: env.projectId, kinds: ["mode.changed"] });
    expect(changed.at(-1)?.payload).toMatchObject({
      mode: false,
      through: { role: "pm", grantId: null, quote: words },
    });
  });
});

describe("who asked for a release", () => {
  const releases = () => ownerReleasesOf(env.s.db, env.projectId);

  it("is kept when a manager starts one under the release cover, and only then", async () => {
    const args = { tag: "v1.2.0", sessionId: "worker" };
    expect((await env.call("pm", "release_for_owner", args)).text).toMatch(/no live grant/);
    env.granted("pm", ["merge"]);
    expect((await env.call("pm", "release_for_owner", args)).text).toMatch(/releasing/);
    expect((await env.call("worker", "release_for_owner", args)).isError).toBe(true);
    expect(releases()).toEqual([]);

    const grantId = env.granted("pm", ["release"]);
    const res = await env.call("pm", "release_for_owner", args);
    expect(res.isError, res.text).toBe(false);
    expect(releases()).toMatchObject([
      { tag: "v1.2.0", releaseSessionId: "worker", askedBy: { role: "pm", grantId } },
    ]);
    expect(env.told()[0]?.title).toContain("Started a release (v1.2.0)");
  });

  it("is kept when a release card is allowed, not for another card", async () => {
    const before = releases().length;
    const grantId = env.granted("pm", ["approvals", "release"]);
    const allow = (command: string) =>
      env.call("pm", "answer_approval", {
        inboxItemId: env.ask("worker", {
          kind: "approval_request",
          action: "command",
          title: "Run a command",
          command,
          options: ["allow_once", "deny"],
        }),
        decision: "allow_once",
      });
    await allow("pnpm install");
    expect(releases()).toHaveLength(before);
    expect((await allow("scripts/harden/release.sh --push")).isError).toBe(false);
    expect(releases()).toHaveLength(before + 1);
    expect(releases()[0]).toMatchObject({ releaseSessionId: "worker", askedBy: { grantId } });
  });
});
