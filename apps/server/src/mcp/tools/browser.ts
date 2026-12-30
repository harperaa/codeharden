import { BrowserElementRef, type BrowserTab, MAX_FOCUS_TYPE_CHARS } from "@codeden/contracts";
import { z } from "zod";
import { browserAgent } from "../browser-agent";
import { defineTool, ToolError } from "../define";
import { actionReply, tabText } from "./browser-result";

/**
 * Agent browser tools (§12.2): agents drive the same session browser the user watches in the
 * panel. Every call acts on the caller's own session (taken from its MCP token), never on a
 * session named in the input.
 */

const TabId = z.string().min(1).max(100).optional();
export const tabId = TabId.describe("Tab id (t1, t2, ...); default: the active tab");
/** For tools that act on a ref, whose own tab is the only one it works in. */
export const refTabId = TabId.describe("Tab id (t1, t2, ...); default: the ref's own tab");
/** For keys, clicks and scripts that name no element. */
export const inputTabId = TabId.describe(
  "Tab id (t1, t2, ...); default: the tab you last read or acted in",
);
/** What a tool that names no element says about the rule (`looks.ts` in the runner). */
export const SEEN_ONLY =
  "Works only in a page you have seen: when the tab went to another site, or a frame took the keyboard, since your last browser_snapshot, browser_find or browser_screenshot, nothing is sent and you are told to read it again.";
export const ref = BrowserElementRef.describe(
  "Element ref from browser_snapshot or browser_find, e.g. e12, or t2e12 in tab t2. It belongs to the page it was read from: read again after the page changes to another",
);

/** One line per tab, `*` marking the active one. */
export function tabLines(tabs: BrowserTab[]): string {
  return tabs.map((t) => `${t.active ? "*" : " "} ${tabText(t)}`).join("\n");
}

export const browserNavigate = defineTool({
  name: "browser_navigate",
  description:
    "Open a URL in your session's browser (the same browser the user sees in CodeDen's browser panel). Opens the browser on first use. Bare host:port gets http://. Files on disk (file://) are refused: serve them over HTTP. Returns once the page has settled; follow with browser_snapshot to read it.",
  roles: ["agent"],
  scope: "session",
  input: z.object({ url: z.string().min(1).max(8_000), tabId }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const result = await services.browser.agentNavigate(
      sessionId,
      await browserAgent(ctx),
      input.url,
      input.tabId,
    );
    const { tabs } = await services.browser.tabs(sessionId);
    const status = result.status ? ` (HTTP ${result.status})` : "";
    return actionReply(
      `Navigated to ${result.url ?? input.url}${status}.\nTabs:\n${tabLines(tabs)}`,
      result,
    );
  },
});

export const browserClick = defineTool({
  name: "browser_click",
  description:
    "Click an element by its ref from browser_snapshot. Returns once the page has settled, with what changed besides its content (address, new tabs, errors). For things without a useful ref (canvas, map, drag handle), click at screenshot coordinates with browser_mouse. To pick an option of a <select> menu (a combobox, or a listbox, in the snapshot) use browser_select, and to upload files (a file input, or a button or drop zone that opens a file chooser) use browser_upload: their popups can't be clicked.",
  roles: ["agent"],
  scope: "session",
  input: z.object({
    ref,
    button: z.enum(["left", "middle", "right"]).optional(),
    doubleClick: z.boolean().optional(),
    tabId: refTabId,
  }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const result = await services.browser.agentCommand({
      name: "browser.click",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    return actionReply(`Clicked ${input.ref}.`, result);
  },
});

export const browserType = defineTool({
  name: "browser_type",
  description: `Fill an editable element (input, textarea, contenteditable) by ref, replacing its value (for a <select> menu use browser_select, for a file input browser_upload). Without a ref, types the text as key presses into whatever has focus (at most ${MAX_FOCUS_TYPE_CHARS} characters), e.g. after clicking into a canvas editor with browser_mouse. \`submit: true\` presses Enter afterwards. Without a ref: ${SEEN_ONLY.charAt(0).toLowerCase()}${SEEN_ONLY.slice(1)}`,
  roles: ["agent"],
  scope: "session",
  input: z
    .object({
      ref: ref.optional(),
      text: z.string().max(100_000),
      submit: z.boolean().optional(),
      tabId: TabId.describe(
        "Default: the ref's own tab, or without a ref the tab you last read or acted in",
      ),
    })
    .refine((v) => v.ref !== undefined || v.text.length <= MAX_FOCUS_TYPE_CHARS, {
      message: `Without a ref, type at most ${MAX_FOCUS_TYPE_CHARS} characters`,
      path: ["text"],
    }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const result = await services.browser.agentCommand({
      name: "browser.type",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    const where = input.ref ? `into ${input.ref}` : "at the focused element";
    return actionReply(`Typed ${where}${input.submit ? " and pressed Enter" : ""}.`, result);
  },
});

export const browserPress = defineTool({
  name: "browser_press",
  description: `Press a key or chord on the focused element, e.g. Enter, Escape, Control+A. ${SEEN_ONLY}`,
  roles: ["agent"],
  scope: "session",
  input: z.object({ key: z.string().min(1).max(60), tabId: inputTabId }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const result = await services.browser.agentCommand({
      name: "browser.press",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    return actionReply(`Pressed ${input.key}.`, result);
  },
});

const WAIT_TIMED_OUT = "Timed out before it matched.";
/** Whether a browser_wait result says that it gave up. */
export const waitTimedOut = (result: string) => result === WAIT_TIMED_OUT;

export const browserWait = defineTool({
  name: "browser_wait",
  description:
    "Wait until a CSS selector is visible, some text appears, or the network is idle (pass exactly one). Browser actions already wait for the page to settle, so use this for something slower.",
  roles: ["agent"],
  scope: "session",
  input: z
    .object({
      selector: z.string().min(1).optional(),
      text: z.string().min(1).optional(),
      networkIdle: z.boolean().optional(),
      timeoutMs: z.int().min(1).max(60_000).optional(),
      tabId,
    })
    .refine((v) => [v.selector, v.text, v.networkIdle || undefined].filter(Boolean).length === 1, {
      message: "Pass exactly one of selector, text or networkIdle",
    }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const { matched } = await services.browser.agentCommand({
      name: "browser.wait",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    return matched ? "Matched." : WAIT_TIMED_OUT;
  },
});

export const browserEvaluate = defineTool({
  name: "browser_evaluate",
  description:
    "Evaluate a JavaScript expression or function source in the page and return its JSON result. Use it to read page state that the snapshot does not show; prefer browser_click and browser_type for interaction. Runs with a 5 second timeout and a result size cap. " +
    SEEN_ONLY,
  roles: ["agent"],
  scope: "session",
  input: z.object({ expression: z.string().min(1).max(20_000), tabId: inputTabId }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const result = await services.browser.agentCommand({
      name: "browser.evaluate",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
    });
    return result.truncated ? `${result.json}\n(result truncated)` : result.json;
  },
});

export const browserOpenDevServer = defineTool({
  name: "browser_open_dev_server",
  description:
    "Open a local dev server (http://localhost:<port>) in a new tab of your browser. Without a port, CodeDen looks for dev servers you started and opens the only one, or lists them.",
  roles: ["agent"],
  scope: "session",
  input: z.object({
    port: z.int().min(1).max(65535).optional(),
    path: z.string().startsWith("/").max(2_000).optional(),
  }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    let port = input.port;
    if (port === undefined) {
      const servers = await services.browser.devServers();
      if (servers.length === 0) {
        throw new ToolError("No dev server found. Start one, then pass its port.");
      }
      if (servers.length > 1) {
        return `Several dev servers are running; call again with a port:\n${servers
          .map((s) => `- ${s.url}${s.pid ? ` (pid ${s.pid})` : ""}`)
          .join("\n")}`;
      }
      port = servers[0]?.port as number;
    }
    const { tab, ...result } = await services.browser.agentOpenDevServer(
      sessionId,
      await browserAgent(ctx),
      port,
      input.path,
    );
    return actionReply(
      `Opened ${tab.url} in tab ${tab.tabId}. Use browser_snapshot to read it.`,
      result,
    );
  },
});
