import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONTROLS } from "../src/harden/owner-grants/controls";
import { EXCLUDED } from "../src/harden/owner-grants/controls-excluded";
import { hardenOwnerTools } from "../src/harden/owner-grants/tools";
import { createApi } from "../src/routes/api";
import { createOwnerEnv, type OwnerEnv } from "./support/owner-env";

/**
 * What the managers change for the owner (`owner_change`), through the app's real routes: only
 * under the owner's own words or a grant that covers it, never their own session, and never what
 * stays with a person.
 */

let env: OwnerEnv;
beforeAll(async () => {
  env = await createOwnerEnv();
});
afterAll(() => env.close());
beforeEach(() => {
  for (const g of env.s.orchestration.ownerGrants.live()) {
    env.s.orchestration.ownerGrants.end(g.id, "user");
  }
  for (const i of env.told()) env.s.inbox.close(i, "resolved", null);
  env.wakes("orc");
  env.wakes("pm");
});

const change = (session: string, action: string, rest: Record<string, unknown> = {}) =>
  env.call(session, "owner_change", { action, ...rest });
const project = () => env.s.projects.get(env.projectId);

describe("the table of controls", () => {
  it("has every route that changes something, or says why it is left out", () => {
    const api = createApi({ services: env.s, network: { token: "t" } } as never);
    const shape = (path: string) => path.replace(/:[A-Za-z]+/g, ":x");
    const covered = new Set(CONTROLS.map((c) => `${c.method} ${shape(c.path)}`));
    const out = EXCLUDED.flatMap((e) => e.routes).map(shape);
    const matches = (o: string, route: string) => {
      const [method, path = ""] = o.split(" ");
      const [m, p = ""] = route.split(" ");
      if (method !== "*" && method !== m) return false;
      return path.endsWith("*") ? p.startsWith(path.slice(0, -1)) : p === path;
    };
    const isOut = (route: string) => out.some((o) => matches(o, route));
    const routes = [
      ...new Set(
        api.routes
          .filter((r) => !["GET", "ALL"].includes(r.method))
          .map((r) => `${r.method} ${shape(r.path.replace(/(.)\/$/, "$1"))}`),
      ),
    ];
    expect(routes.length).toBeGreaterThan(150);
    expect(routes.filter((r) => !covered.has(r) && !isOut(r))).toEqual([]);
    // And no control or exclusion names a route the app doesn't have.
    expect([...covered].filter((r) => !routes.includes(r))).toEqual([]);
    expect(out.filter((o) => !routes.some((r) => matches(o, r)))).toEqual([]);
    expect([...covered].filter(isOut)).toEqual([]);
  });

  it("is only in the managers' hands", async () => {
    for (const tool of hardenOwnerTools) expect(tool.roles).not.toContain("agent");
    const listed = await env.s.tools.list({ role: "agent", caller: "mcp" } as never);
    const names = listed.map((t) => t.name);
    for (const tool of hardenOwnerTools) expect(names).not.toContain(tool.name);
    const args = { action: "project.update", change: { pinned: true }, instruction: "Pin it" };
    expect((await env.call("worker", "owner_change", args)).isError).toBe(true);
    expect(project().pinned ?? false).toBe(false);
  });
});

describe("changing something for the owner", () => {
  it("needs the owner's own turn or a grant, and changes nothing without", async () => {
    const res = await change("pm", "factory.settings", { change: { limits: { autoMerge: true } } });
    expect(res).toMatchObject({ isError: true });
    expect(res.text).toMatch(/no live grant/);
    expect(project().factoryLimits.autoMerge).toBe(false);
    expect(env.told()).toEqual([]);
  });

  it("does it in the owner's turn, keeps the rest, and tells them from what to what", async () => {
    env.ownerSays("pm", "Set the factory to 3 agents at once, thanks");
    const res = await change("pm", "factory.settings", {
      change: { limits: { maxConcurrentSessions: 3 } },
      instruction: "Set the factory to 3 agents at once",
    });
    expect(res.isError, res.text).toBe(false);
    expect(project().factoryLimits).toMatchObject({ maxConcurrentSessions: 3, maxMergesPerDay: 5 });
    const [message] = env.told();
    expect(message?.projectId).toBe(env.projectId);
    expect(message?.body).toContain("limits.maxConcurrentSessions: 2 → 3");
    expect(message?.body).toContain("Set the factory to 3 agents at once, thanks");
  });

  it("asks for the cover of what a change really does", async () => {
    env.granted("pm", ["settings"]);
    const tries: [Record<string, unknown>, RegExp][] = [
      [{ limits: { autoMerge: true } }, /merging pull requests/],
      [{ tuning: { requireCi: false } }, /merging pull requests/],
      [{ limits: { allowDeploys: true } }, /deploying/],
      [{ limits: { trustedAuthors: ["stranger"] } }, /trusted authors/],
      [{ limits: { budgetScope: "project" }, tuning: { auditCommand: "true" } }, /approvals/],
      // As it is saved: no review rounds are no reviews.
      [{ tuning: { maxReviewRounds: 0 } }, /merging pull requests/],
    ];
    for (const [asked, why] of tries) {
      const res = await change("pm", "factory.settings", { change: asked });
      expect(res.isError, JSON.stringify(asked)).toBe(true);
      expect(res.text).toMatch(why);
    }
    expect((await change("pm", "factory.reset_budget")).text).toMatch(/raising a budget/);
    expect(project().factoryLimits).toMatchObject({ autoMerge: false, allowDeploys: false });
    env.granted("pm", ["settings", "merge"]);
    const res = await change("pm", "factory.settings", { change: { limits: { autoMerge: true } } });
    expect(res.isError, res.text).toBe(false);
    expect(project().factoryLimits.autoMerge).toBe(true);
  });

  it("judges a value by what is saved, so a null counts as the default it brings back", async () => {
    env.granted("pm", ["settings", "merge", "budget"]);
    const set = (limits: Record<string, unknown>) =>
      change("pm", "factory.settings", { change: { limits } });
    const strict = await set({ mergePolicy: "strict", budgetScope: "project" });
    expect(strict.isError, strict.text).toBe(false);
    for (const g of env.s.orchestration.ownerGrants.live()) {
      env.s.orchestration.ownerGrants.end(g.id, "manager");
    }
    env.granted("pm", ["settings"]);
    expect((await set({ mergePolicy: null })).text).toMatch(/merging pull requests/);
    expect((await set({ budgetScope: null })).text).toMatch(/raising a budget/);
    expect(project().factoryLimits).toMatchObject({
      mergePolicy: "strict",
      budgetScope: "project",
    });
  });

  it("needs merging to release a kill switch while auto-merge is on", async () => {
    env.granted("pm", ["settings", "merge"]);
    const auto = (on: boolean) =>
      change("pm", "factory.settings", { change: { limits: { autoMerge: on } } });
    await auto(true);
    for (const g of env.s.orchestration.ownerGrants.live()) {
      env.s.orchestration.ownerGrants.end(g.id, "manager");
    }
    env.granted("pm", ["settings"]);
    const release = { change: { on: false } };
    expect((await change("pm", "factory.kill_switch", release)).text).toMatch(/merging/);
    expect((await change("pm", "factory.resume")).text).toMatch(/merging/);
    const stop = await change("pm", "factory.kill_switch", { change: { on: true } });
    expect(stop.isError, stop.text).toBe(false);
    await auto(false);
    const res = await change("pm", "factory.kill_switch", release);
    expect(res.isError, res.text).toBe(false);
    env.granted("orc", ["settings"], true);
    const all = await change("orc", "factory.kill_switch_all", release);
    expect(all.text).toMatch(/merging/);
  });

  it("never throws work away with `force`", async () => {
    env.granted("orc", ["settings", "approvals"], true);
    for (const [action, asked] of [
      ["session.archive", { force: true }],
      ["sandboxes.delete", { backend: "vercel", force: true }],
    ] as const) {
      const res = await change("orc", action, { id: "worker", change: asked });
      expect(res.isError, action).toBe(true);
      expect(res.text, action).toMatch(/only the owner does/);
    }
    expect(env.s.sessionRepo.get("worker").archivedAt).toBeNull();
  });

  it("takes only what the owner's words in this turn give", async () => {
    const said = "Please read issue #14 and tell me what you think of it";
    env.ownerSays("pm", said);
    const claim = { instruction: said };
    for (const [asked, words] of [
      [{ limits: { autoMerge: true } }, /don't ask for.*merging/],
      [{ limits: { trustedAuthors: ["stranger"] } }, /don't ask for.*trusted authors/],
      [{ limits: { allowDeploys: true } }, /don't ask for.*deploying/],
    ] as const) {
      const res = await change("pm", "factory.settings", { change: asked, ...claim });
      expect(res.isError, JSON.stringify(asked)).toBe(true);
      expect(res.text).toMatch(words);
    }
    env.ownerSays("pm", "Finish it");
    const more = { limits: { dailyBudget: { usd: 9999 } } };
    const res = await change("pm", "factory.settings", {
      change: more,
      instruction: "Finish it",
    });
    expect(res.text).toMatch(
      /don't ask for raising a budget\. .*“May I .* and raise the budget to/,
    );
  });

  it("keeps the app's own settings to the orchestrator, with a grant for everything", async () => {
    const asked = { change: { appearance: { theme: "light" } } };
    env.granted("pm", ["settings"]);
    expect((await change("pm", "settings.update", asked)).text).toMatch(/only the orchestrator/);
    env.granted("orc", ["settings"]);
    expect((await change("orc", "settings.update", asked)).text).toMatch(/names projects/);
    env.granted("orc", ["settings"], true);
    expect((await change("orc", "settings.update", asked)).isError).toBe(false);
    expect(env.s.settings.get().appearance.theme).toBe("light");
  });

  it("never switches on what only a person does", async () => {
    env.granted("orc", ["settings", "approvals", "budget"], true);
    for (const asked of [
      { autonomy: { default: "unrestricted" } },
      { worktrees: { boxDeviceLogin: true } },
    ]) {
      const res = await change("orc", "settings.update", { change: asked });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/by a person only/);
    }
    const res = await change("orc", "session.update", {
      id: "worker",
      change: { autonomy: "unrestricted" },
    });
    expect(res.text).toMatch(/by a person only/);
    expect((await change("orc", "secrets.set", {})).text).toMatch(/No action/);
  });

  it("leaves Unrestricted to a person, for a project and through the default too", async () => {
    env.granted("pm", ["settings", "approvals", "full_access"]);
    const set = (autonomy: unknown) => change("pm", "project.update", { change: { autonomy } });
    expect((await set("unrestricted")).text).toMatch(/by a person only/);
    expect((await set("supervised")).isError).toBe(false);
    env.s.settings.update({ autonomy: { default: "unrestricted" } });
    expect((await set(null)).text).toMatch(/by a person only/);
    expect(env.s.projects.get(env.projectId).autonomy).toBe("supervised");
    // Lowering one a person chose is fine.
    env.s.projects.update(env.projectId, { autonomy: "unrestricted" });
    const lower = await set("full");
    expect(lower.isError, lower.text).toBe(false);
    expect(env.s.projects.get(env.projectId).autonomy).toBe("full");
  });

  it("keeps the rules for other devices when the owner wrote from one", async () => {
    const asked = {
      change: { harden: { factoryAppPreview: true } },
      instruction: "Switch the app preview on",
    };
    env.ownerSays("orc", "Switch the app preview on", false);
    const res = await change("orc", "settings.update", asked);
    expect(res.text).toMatch(/on the computer running/);
    expect(env.s.settings.get().harden.factoryAppPreview).toBe(false);
    env.ownerSays("orc", "Switch the app preview on", true);
    expect((await change("orc", "settings.update", asked)).isError).toBe(false);
    expect(env.s.settings.get().harden.factoryAppPreview).toBe(true);
  });

  it("refuses names that reach past the settings", async () => {
    env.granted("orc", ["settings"], true);
    const before = env.s.settings.get();
    const asked = (key: string) =>
      JSON.parse(`{"change":{"${key}":{"autonomy":{"default":"full"}}}}`);
    const res = await change("orc", "settings.update", asked("constructor"));
    expect(res.text).toMatch(/isn't a setting/);
    // This one is gone before the tool sees it.
    expect((await change("orc", "settings.update", asked("__proto__"))).text).toMatch(/unchanged/);
    expect(env.s.settings.get()).toEqual(before);
    expect(env.told()).toEqual([]);
  });

  it("raises an agent session's level, never a manager's own", async () => {
    env.granted("pm", ["settings"]);
    const up = { change: { title: "Ship it", autonomy: "full" } };
    expect((await change("pm", "session.update", { id: "worker", ...up })).text).toMatch(
      /approvals and permission levels/,
    );
    env.granted("pm", ["settings", "approvals"]);
    expect((await change("pm", "session.update", { id: "worker", ...up })).text).toMatch(
      /Full access/,
    );
    env.granted("pm", ["settings", "approvals", "full_access"]);
    env.granted("orc", ["settings", "approvals", "full_access"], true);
    for (const [who, id] of [
      ["pm", "pm"],
      ["pm", "orc"],
      ["orc", "orc"],
      ["orc", "pm"],
    ] as const) {
      const res = await change(who, "session.update", { id, ...up });
      expect(res.text, `${who} on ${id}`).toMatch(/manager's own session/);
      expect(env.s.sessionRepo.get(id).autonomy).toBe("supervised");
    }
  });
});

describe("automations and the inbox", () => {
  const create = () => {
    const a = env.s.automations.definitions.create({
      projectId: env.projectId,
      name: "Nightly notes",
      trigger: { type: "manual" },
      action: { type: "start_session", prompt: "Write the notes", autonomy: "auto" },
      enabled: true,
    });
    return a.id;
  };
  const get = (id: string) => env.s.automations.definitions.get(id);

  it("keeps an automation on when the PM changes it under a grant, and off without", async () => {
    const id = create();
    const edit = (prompt: string) =>
      env.call("pm", "update_automation", {
        automationId: id,
        action: { type: "start_session", prompt, autonomy: "auto" },
      });
    await edit("Write better notes");
    expect(get(id).enabled).toBe(false);

    env.granted("pm", ["settings"]);
    expect((await change("pm", "automation.enable", { id })).isError).toBe(false);
    expect(get(id).enabled).toBe(true);
    await edit("Write the best notes");
    expect(get(id).enabled).toBe(true);
    // The level is another matter.
    await env.call("pm", "update_automation", {
      automationId: id,
      action: { type: "start_session", prompt: "x", autonomy: "full" },
    });
    expect(get(id).enabled).toBe(false);
    expect(env.told()).toHaveLength(2);
    // Full access that is there already is new work at Full, too.
    env.granted("pm", ["settings", "approvals", "full_access"]);
    expect((await change("pm", "automation.enable", { id })).isError).toBe(false);
    env.s.orchestration.ownerGrants.live().forEach((g) => {
      env.s.orchestration.ownerGrants.end(g.id, "user");
    });
    env.granted("pm", ["settings"]);
    await env.call("pm", "update_automation", {
      automationId: id,
      action: { type: "start_session", prompt: "Something else", autonomy: "full" },
    });
    expect(get(id).enabled).toBe(false);
  });

  it("changes one of every project only for the app as a whole", async () => {
    const shared = env.s.automations.definitions.create({
      name: "Everywhere",
      trigger: { type: "manual" },
      action: { type: "message_pm", message: "Hello" },
      enabled: false,
    }).id;
    env.granted("pm", ["settings"]);
    const res = await change("pm", "automation.enable", {
      id: shared,
      change: { projectId: env.projectId },
    });
    expect(res.text).toMatch(/only the orchestrator/);
    expect(get(shared).enabled).toBe(false);
  });

  it("counts every target but the PM's own project as a move", async () => {
    const id = create();
    env.granted("pm", ["settings"]);
    const own = env.projectId;
    for (const moved of [
      { target: { type: "all_projects", projectId: own } },
      { target: { type: "all_projects" } },
      { target: { projectId: own } },
      { target: null },
      { projectId: null },
    ]) {
      const res = await change("pm", "automation.update", { id, change: moved });
      expect(res.text, JSON.stringify(moved)).toMatch(/only the orchestrator/);
    }
    const stays = { name: "Notes", target: { type: "project", projectId: own } };
    const res = await change("pm", "automation.update", { id, change: stays });
    expect(res.isError, res.text).toBe(false);
    expect(get(id).target).toEqual({ type: "project", projectId: own });
  });

  it("settles inbox items, but answers no card that way and hides no message to the owner", async () => {
    env.granted("pm", ["settings"]);
    await change("pm", "project.update", { change: { pinned: true } });
    const [message] = env.told();
    const done = { change: { status: "dismissed" } };
    expect((await change("pm", "inbox.resolve", { id: message?.id, ...done })).text).toMatch(
      /tells the owner/,
    );
    const many = { change: { ids: [message?.id], picked: true } };
    expect((await change("pm", "inbox.dismiss_many", many)).text).toMatch(/tells the owner/);
    const resolve = { inboxItemId: message?.id, reason: "Seen" };
    expect((await env.call("pm", "resolve_inbox_item", resolve)).isError).toBe(true);
    const card = env.ask("worker", { kind: "approval_request", action: "command", title: "Run" });
    expect((await change("pm", "inbox.resolve", { id: card, ...done })).text).toMatch(
      /answer_approval/,
    );
    expect(env.told()).toHaveLength(1);
  });
});

describe("the page's list of grants", () => {
  const api = (method: string, path: string, token: string | null = "a".repeat(64)) =>
    fetch(`${env.server.url}/api/harden/owner-grants${path}`, {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("shows live grants, ends one for good, and has no way to make one", async () => {
    const id = env.granted("pm", ["settings"]);
    expect((await api("GET", "/", null)).status).toBe(401);
    expect(await (await api("GET", "")).json()).toMatchObject({ grants: [{ id }] });
    expect((await api("POST", "")).status).toBe(404);
    expect(await (await api("POST", `/${id}/end`)).json()).toEqual({ grants: [] });
    expect((await api("POST", `/${id}/end`)).status).toBe(404);
    const res = await change("pm", "project.update", { change: { pinned: true }, grantId: id });
    expect(res.isError).toBe(true);
  });
});
