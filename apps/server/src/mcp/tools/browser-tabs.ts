import { z } from "zod";
import { browserAgent } from "../browser-agent";
import { defineTool, ToolError } from "../define";
import { ref, refTabId, tabId, tabLines } from "./browser";
import { actionReply } from "./browser-result";

const ACTIONS = ["list", "open", "switch", "close", "back", "forward", "reload"] as const;

/** Fields that belong to some actions only, so a mistaken call fails instead of doing less. */
const input = z
  .object({
    action: z
      .enum(ACTIONS)
      .describe(
        "list; open (a new tab, at `url` when given); switch and close (need tabId); back, forward and reload",
      ),
    url: z.string().min(1).max(8_000).optional().describe("open: the address of the new tab"),
    tabId,
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if ((v.action === "switch" || v.action === "close") && !v.tabId) {
      issue("tabId", `${v.action} needs a tabId (see action: "list")`);
    }
    if (v.url !== undefined && v.action !== "open") {
      issue("url", `url is for open, not ${v.action}. Use browser_navigate to open it in this tab`);
    }
    if (v.tabId !== undefined && v.action === "open") {
      issue("tabId", "open makes a new tab. Use browser_navigate to open a URL in an existing one");
    }
  });

/** `browser_tabs` (§12.2): the session browser's tabs, and a tab's history. */
export const browserTabs = defineTool({
  name: "browser_tabs",
  description:
    "List, open, switch to or close your browser's tabs, or take a tab back, forward or reload it. Reading and navigating use the active tab unless you pass a tabId. Actions stay in the tab of their ref, or the one you last read or acted in; read a tab you switched to before typing into it.",
  roles: ["agent"],
  scope: "session",
  input,
  handler: async ({ action, url, tabId }, ctx) => {
    const { services, sessionId } = ctx;
    const { browser } = services;
    const list = async () => {
      const { open, tabs } = await browser.tabs(sessionId);
      return open ? `Tabs:\n${tabLines(tabs)}` : "Your browser is closed.";
    };
    if (action === "list") return list();
    if (action === "open" && !(await browser.tabs(sessionId)).open) {
      // The first tab opens with the browser, on the engine agents get.
      const result = await browser.agentNavigate(
        sessionId,
        await browserAgent(ctx),
        url ?? "about:blank",
      );
      return actionReply(`Opened the browser.\n${await list()}`, result);
    }
    switch (action) {
      case "open": {
        const { tab, ...result } = await browser.agentCommand({
          name: "browser.tabs.open",
          sessionId,
          ...(await browserAgent(ctx)),
          url,
        });
        return actionReply(`Opened tab ${tab.tabId}.\n${await list()}`, result);
      }
      case "switch":
      case "close": {
        // Checked by the schema.
        if (!tabId) throw new ToolError(`${action} needs a tabId`);
        const name = action === "switch" ? "browser.tabs.activate" : "browser.tabs.close";
        await browser.agentCommand({ name, sessionId, ...(await browserAgent(ctx)), tabId });
        return `${action === "switch" ? "Switched to" : "Closed"} tab ${tabId}.\n${await list()}`;
      }
      default: {
        const { url: now, ...result } = await browser.agentCommand({
          name: "browser.history",
          sessionId,
          ...(await browserAgent(ctx)),
          action,
          tabId,
        });
        const done = action === "reload" ? "Reloaded" : `Went ${action}: now at`;
        return actionReply(`${done} ${now}`, result);
      }
    }
  },
});

/** `browser_hover` (§12.2): hover menus and tooltips, by ref. */
export const browserHover = defineTool({
  name: "browser_hover",
  description:
    "Move the pointer onto an element by its ref and leave it there, for menus and tooltips that open on hover.",
  roles: ["agent"],
  scope: "session",
  input: z.object({ ref, tabId: refTabId }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const result = await services.browser.agentCommand({
      name: "browser.hover",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    return actionReply(`Hovering over ${input.ref}.`, result);
  },
});
