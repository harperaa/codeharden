import { expect, type Page, test } from "@playwright/test";

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`global setup did not set ${name}`);
  return value;
};

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.request.fetch(`${env("CODEDEN_E2E_URL")}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${env("CODEDEN_E2E_TOKEN")}` },
    data: body,
  });
  const json = (await res.json().catch(() => null)) as T;
  expect(res.status(), `${method} ${path}: ${JSON.stringify(json)}`).toBeLessThan(300);
  return json;
}

/** The demo repo's project (created by an earlier spec, or here). */
async function projectId(page: Page): Promise<string> {
  const repo = env("CODEDEN_E2E_REPO");
  const snap = await api<{ projects: { id: string; path: string }[] }>(page, "GET", "/snapshot");
  const norm = (p: string) => p.replaceAll("\\", "/").toLowerCase();
  const found = snap.projects.find((p) => norm(p.path) === norm(repo));
  if (found) return found.id;
  const created = await api<{ project: { id: string } }>(page, "POST", "/projects", {
    source: { type: "local", path: repo },
  });
  return created.project.id;
}

const composer = (page: Page) => page.getByLabel("Message", { exact: true });
const tray = (page: Page) => page.getByRole("region", { name: "Queued messages" });
const approve = (page: Page) => page.getByRole("button", { name: "Approve once", exact: true });

async function type(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Session states in which a turn is still on its way or running (an approval included). */
const BUSY = new Set(["queued", "starting", "running", "waiting"]);

/**
 * Wait until no turn runs, approving anything the Fake provider asks along the way.
 *
 * With `rolePath` (the role session's `/orchestration/...` path) the server says whether a turn
 * still runs: a page that hasn't loaded its snapshot yet shows the start composer with no Stop
 * button, so the page alone can't tell an idle chat from one still loading. A role session's
 * earlier turn can still be waiting there: its status digest can quote another session's
 * `[approval]` prompt, which makes the Fake provider ask (m2's PM turn does).
 */
async function settle(page: Page, rolePath?: string) {
  await expect(composer(page)).toBeVisible();
  await expect(async () => {
    if (await approve(page).isVisible()) await approve(page).click();
    if (rolePath) {
      const { session } = await api<{ session: { status: string } | null }>(page, "GET", rolePath);
      expect(session && BUSY.has(session.status), `role session ${session?.status}`).toBeFalsy();
    }
    // A role may briefly have no Stop button between the status digest and a queued turn.
    await expect(tray(page)).toHaveCount(0, { timeout: 1000 });
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

/** A role chat: a held turn, then a message that waits in the tray, then cleanup. */
async function trayInRoleChat(page: Page, url: string, rolePath: string, label: string) {
  // Load the chat slowly, as a busy machine does: the snapshot arrives after the first look.
  await page.route("**/api/snapshot", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto(url);
  await settle(page, rolePath);
  await type(page, `${label}: hold on [approval]`);
  await expect(approve(page).first()).toBeVisible({ timeout: 30_000 });
  // The held turn is this message's own, not an earlier one it queued behind.
  await expect(tray(page)).toHaveCount(0);
  await type(page, `${label}: and after that`);
  await expect(tray(page)).toContainText(`${label}: and after that`);
  await expect(tray(page).getByText("Next")).toBeVisible();
  await settle(page, rolePath);
  await expect(tray(page)).toHaveCount(0, { timeout: 30_000 });
  // The queued message's own turn may ask too (its digest quotes `[approval]` prompts).
  await settle(page, rolePath);
  await page.unroute("**/api/snapshot");
}

test.beforeEach(async ({ page }) => {
  await page.goto(env("CODEDEN_E2E_LAUNCH_URL"));
  await api(page, "POST", "/setup/complete", {});
  await api(page, "PATCH", "/settings", {
    providers: { orchestrator: { provider: "fake" }, pm: { provider: "fake" } },
  });
});

test("messages sent during a turn wait in the tray, can be edited or deleted, then deliver", async ({
  page,
}) => {
  const project = await projectId(page);
  const started = await api<{ status: string; sessionId: string }>(page, "POST", "/sessions", {
    projectId: project,
    provider: "fake",
    purpose: "Queue behind an approval",
    input: { text: "Change a file [approval]" },
  });
  expect(started.status).toBe("started");
  await page.goto(`${env("CODEDEN_E2E_URL")}/sessions/${started.sessionId}`);
  await expect(page.getByText("Approval needed").first()).toBeVisible({ timeout: 30_000 });

  await test.step("send three messages while the turn waits", async () => {
    for (const text of ["Then run the tests", "Then update the docs", "Then open a PR"]) {
      await type(page, text);
    }
    const rows = tray(page).getByTestId("queued-message");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("Next");
    await expect(rows.nth(0)).toContainText("Then run the tests");
    await expect(rows.nth(1)).toContainText("2nd");
    await expect(rows.nth(2)).toContainText("3rd");
    // The Fake provider can steer, so each message offers send-now.
    await expect(rows.nth(0).getByRole("button", { name: "Send now" })).toBeVisible();
  });

  await test.step("edit the first and delete the second", async () => {
    const rows = tray(page).getByTestId("queued-message");
    await rows.nth(0).getByRole("button", { name: "Edit" }).click();
    const box = tray(page).getByRole("textbox", { name: "Edit queued message" });
    await box.fill("Then run the whole test suite");
    await tray(page).getByRole("button", { name: "Save" }).click();
    await expect(rows.nth(0)).toContainText("Then run the whole test suite");
    await rows.nth(1).getByRole("button", { name: "Delete" }).click();
    await expect(rows).toHaveCount(2);
    await expect(tray(page)).not.toContainText("Then update the docs");
  });

  await test.step("approve: the queue delivers one message per turn into the transcript", async () => {
    await approve(page).click();
    await expect(tray(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText("Echo: Then run the whole test suite")).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText("Echo: Then open a PR")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Echo: Then update the docs")).toHaveCount(0);
  });
});

test("the orchestrator and PM chats show the tray too", async ({ page }) => {
  const project = await projectId(page);
  await trayInRoleChat(
    page,
    `${env("CODEDEN_E2E_URL")}/projects/${project}/pm`,
    `/orchestration/projects/${project}/pm`,
    "PM",
  );
  await trayInRoleChat(
    page,
    `${env("CODEDEN_E2E_URL")}/orchestrator`,
    "/orchestration/orchestrator",
    "Orchestrator",
  );
});
