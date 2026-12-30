import {
  type AutomationListItem,
  AutomationListResponse,
  AutomationRun,
  ScheduledRun,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

const NOTES_FILE = [
  "---",
  "name: Notes reminder",
  "trigger:",
  "  type: manual",
  "action: message_pm",
  "---",
  "Review the project notes for {{project.name}}.",
].join("\n");

describe("automations (§10): scheduler, guards, runs, PM tools, files", () => {
  let h: Harness;
  let clock = new Date("2026-11-07T10:00:30Z");
  let auditId: string;
  const runs = async (automationId: string) =>
    AutomationRun.array().parse(
      (await h.api("GET", `/automations/runs?automationId=${automationId}`)).body,
    );
  const upcoming = async () =>
    ScheduledRun.array().parse(
      (await h.api("GET", `/automations/upcoming?projectId=${h.projectId}`)).body,
    );
  const list = async () =>
    AutomationListResponse.parse(
      (await h.api("GET", `/automations?projectId=${h.projectId}`)).body,
    );
  const tick = async (at: string) => {
    clock = new Date(at);
    await h.server.services.automations.scheduler.tick();
  };
  const create = async (body: Record<string, unknown>) => {
    const res = await h.api("POST", "/automations", { projectId: h.projectId, ...body });
    expect(res.status).toBe(201);
    return (res.body as AutomationListItem).automation.id;
  };

  beforeAll(async () => {
    h = await startHarness(
      {
        automations: { now: () => clock, rescanMs: 0 },
        orchestration: { wake: { debounceMs: 50, maxWaitMs: 300 } },
        github: { sync: false },
      },
      { ".codeden/automations/notes-reminder.md": NOTES_FILE },
    );
  });
  afterAll(async () => {
    await h?.close();
  });

  it("starts a session on schedule; a second fire while it runs is skipped and the PM told", async () => {
    auditId = await create({
      name: "Audit",
      trigger: { type: "cron", expression: "*/5 * * * *", timezone: "UTC" },
      action: {
        type: "start_session",
        prompt: "[approval] Audit {{project.name}}",
        provider: "fake",
      },
      workKey: "automation:security-audit",
      enabled: true,
    });
    expect(await upcoming()).toEqual([
      expect.objectContaining({ automationId: auditId, at: "2026-11-07T10:05:00.000Z" }),
    ]);

    await tick("2026-11-07T10:05:01Z");
    const [run] = await runs(auditId);
    expect(run).toMatchObject({
      status: "running",
      triggeredBy: "cron",
      workKey: "automation:security-audit",
    });
    const sessionId = run?.sessionId ?? "";
    const detail = await waitUntil(async () => {
      const d = await h.detail(sessionId);
      return d.session.status === "waiting" ? d : undefined;
    });
    expect(detail.session).toMatchObject({
      startedBy: { kind: "automation", id: auditId },
      automationRunId: run?.id,
      workKey: "automation:security-audit",
    });

    await tick("2026-11-07T10:10:01Z");
    const second = (await runs(auditId))[0];
    expect(second).toMatchObject({ status: "skipped", skipReason: "overlap", sessionId: null });
    const notice = await waitUntil(() =>
      h.server.services.orchestration.notices
        .list({ projectId: h.projectId })
        .find((n) => n.type === "automation.skipped"),
    );
    expect(notice).toMatchObject({
      target: "pm",
      data: { automationId: auditId, reason: "overlap", automationRunId: second?.id },
    });
    expect(h.server.services.orchestration.projectStatus(h.projectId).scheduled[0]).toMatchObject({
      automationId: auditId,
    });
  });

  it("in Manual mode, only runs someone starts happen", async () => {
    expect((await upcoming()).length).toBeGreaterThan(0);
    const manual = await h.api("PUT", `/projects/${h.projectId}/autonomy`, { mode: "manual" });
    expect(manual.status).toBe(200);
    await waitUntil(async () => ((await upcoming()).length === 0 ? true : undefined));
    expect((await list()).automations.every((i) => i.states.every((st) => !st.nextRunAt))).toBe(
      true,
    );
    // An event automation does not fire on its own...
    const onFinish = await create({
      name: "After sessions",
      enabled: true,
      trigger: { type: "event", event: "session.failed" },
      action: { type: "message_pm", message: "A session failed" },
    });
    const sessionId = h.server.services.sessionRepo.list({ projectId: h.projectId })[0]?.id ?? "";
    expect(sessionId).not.toBe("");
    const failedNotice = (id: string) =>
      h.server.services.store.append([
        {
          type: "notice.created",
          sessionId: null,
          payload: {
            notice: {
              id,
              type: "session.failed",
              projectId: h.projectId,
              target: "pm",
              sessionId,
              title: "x",
              data: {},
              createdAt: new Date().toISOString(),
              deliveredAt: null,
            },
          },
        } as never,
      ]);
    failedNotice("n-manual-1");
    await new Promise((r) => setTimeout(r, 200));
    expect(await runs(onFinish)).toEqual([]);
    // ...but a manual run still does.
    const ran = await h.api("POST", `/automations/${onFinish}/run`, { projectId: h.projectId });
    expect((ran.body as { status: string }).status).toBe("started");
    const back = await h.api("PUT", `/projects/${h.projectId}/autonomy`, { mode: "assisted" });
    expect(back.status).toBe(200);
    await waitUntil(async () => ((await upcoming()).length > 0 ? true : undefined));
    // Back in Assisted mode the same event fires on its own.
    failedNotice("n-manual-2");
    await waitUntil(async () => ((await runs(onFinish)).length === 2 ? true : undefined));
  });
});
