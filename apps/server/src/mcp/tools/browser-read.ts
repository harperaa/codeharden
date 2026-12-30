import { BrowserAriaRole, MAX_FIND_RESULTS, redactAndCount } from "@codeden/contracts";
import { z } from "zod";
import { browserAgent } from "../browser-agent";
import { defineTool } from "../define";
import { ref, tabId } from "./browser";
import { dialogNote, tabText } from "./browser-result";

/**
 * The tools an agent reads its browser with (§12.2): the page as an accessibility tree, whole, in
 * part or searched, and what the console and the network logged.
 */

const count = (n: number) => n.toLocaleString("en-US");
const heading = (page: { tabId: string; title: string; url: string }) => `Tab ${tabText(page)}`;
/** Logs show whatever the page wrote and asked for: credentials in it stay out of transcripts. */
const safe = (text: string) => redactAndCount(text).text;

export const browserSnapshot = defineTool({
  name: "browser_snapshot",
  description:
    "Accessibility snapshot of the page as YAML, with element refs (e12, or t2e12 in tab t2) to use in browser_click, browser_type, browser_select and browser_upload. Take a new snapshot after the page changes. `ref` reads only that element's part of the page, `depth` only its first levels. On a page too big for one result, the biggest parts are folded (`# 240 lines folded`): read one by its ref, or look for something with browser_find, which is cheaper when you know what you want.",
  roles: ["agent"],
  scope: "session",
  input: z.object({
    ref: ref.optional().describe("Read only this element and what is in it"),
    depth: z.int().min(1).max(50).optional().describe("How many levels to show"),
    tabId,
  }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const snap = await services.browser.agentCommand({
      name: "browser.snapshot",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    // The page is paused under a dialog: there is nothing else to read until it is answered.
    if (snap.dialog) return `${heading(snap)}\n\n${dialogNote(snap.dialog)}`;
    const whole = snap.chars ? ` (${count(snap.chars)} characters in full)` : "";
    const note = snap.truncated
      ? `\n\nThis is too big for one snapshot${whole}, so its biggest parts are folded. Read a part with its ref, or search with browser_find.`
      : "";
    return `${heading(snap)}\n\n${snap.snapshot}${note}`;
  },
});

export const browserFind = defineTool({
  name: "browser_find",
  description:
    "Search the page's accessibility snapshot for elements by text (name, content or link address, ignoring case), role, or both, and get them with their refs and the elements they are in. Much cheaper than a whole browser_snapshot when you know what you are looking for.",
  roles: ["agent"],
  scope: "session",
  input: z
    .object({
      text: z.string().min(1).max(500).optional().describe('Text to look for, e.g. "Sign in"'),
      role: BrowserAriaRole.optional().describe(
        "Only elements of this role, e.g. button, link, textbox, heading, row",
      ),
      maxResults: z.int().min(1).max(MAX_FIND_RESULTS).optional().describe("Default 20"),
      tabId,
    })
    .refine((v) => v.text !== undefined || v.role !== undefined, "Pass text, role or both"),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const found = await services.browser.agentCommand({
      name: "browser.find",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    if (found.dialog) return `${heading(found)}\n\n${dialogNote(found.dialog)}`;
    if (found.matches === 0) {
      return `${heading(found)}\n\nNothing on the page matches. Try fewer words, or read the page with browser_snapshot.`;
    }
    const shown = found.shown < found.matches ? `, the first ${found.shown} shown` : "";
    const matches = `${count(found.matches)} match${found.matches === 1 ? "" : "es"}${shown}`;
    return `${heading(found)}\n${matches}:\n\n${found.snapshot}`;
  },
});

export const browserLogs = defineTool({
  name: "browser_logs",
  description:
    'Console messages (including page errors) and network requests captured in your browser. `level: "error"` returns only errors and failed requests; "warning" adds warnings. Pass `since` (the last id you saw) to get only new entries.',
  roles: ["agent"],
  scope: "session",
  input: z.object({
    kind: z.enum(["console", "network", "all"]).optional(),
    level: z
      .enum(["error", "warning"])
      .optional()
      .describe("Only console problems at least this severe, and only requests that failed"),
    since: z.int().nonnegative().optional(),
    limit: z.int().min(1).max(500).optional(),
    tabId,
  }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    // Reads captured buffers only: not shown as the agent acting on the page.
    const logs = await services.browser.command({
      name: "browser.logs",
      sessionId,
      ...input,
      limit: input.limit ?? 100,
    });
    const lines: string[] = [];
    if (input.kind !== "network") {
      lines.push(`Console (${logs.console.length}):`);
      for (const e of logs.console) {
        const where = e.url ? ` (${safe(e.url)}${e.line !== undefined ? `:${e.line}` : ""})` : "";
        lines.push(`#${e.id} [${e.level}] ${safe(e.text)}${where}`);
      }
    }
    if (input.kind !== "console") {
      lines.push(`Network (${logs.network.length}):`);
      for (const e of logs.network) {
        const result = e.failure ?? (e.status === null ? "pending" : String(e.status));
        lines.push(`#${e.id} ${e.method} ${safe(e.url)} -> ${result} (${e.resourceType})`);
      }
    }
    return lines.join("\n");
  },
});
