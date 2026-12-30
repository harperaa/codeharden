import type {
  RunnerCommand,
  RunnerCommandName,
  RunnerCommandOf,
  RunnerCommandResult,
} from "@codeden/contracts";
import * as agent from "./agent";
import * as forms from "./forms";
import type { By } from "./looks";
import type { BrowserManager } from "./manager";
import * as pointer from "./pointer";
import { screenshot } from "./screenshot";
import { find, snapshot } from "./snapshot";

export type BrowserCommandName = Extract<RunnerCommandName, `browser.${string}`>;
export type BrowserCommand = RunnerCommandOf<BrowserCommandName>;

type Handlers = {
  [N in BrowserCommandName]: (command: RunnerCommandOf<N>) => Promise<RunnerCommandResult<N>>;
};

/** Whose command it is when an agent sent it; what a person does in the panel is nobody's look. */
const agentOnly = ({ agent, batch }: By): By | undefined =>
  agent === undefined ? undefined : { agent, batch };

export interface BrowserCommandDeps {
  manager: BrowserManager;
}

/** True for `browser.*` runner commands. */
export function isBrowserCommand(command: RunnerCommand): command is BrowserCommand {
  return command.name.startsWith("browser.");
}

export interface BrowserCommandHandlers {
  handlers: Handlers;
  /** Execute any `browser.*` command. */
  execute(command: BrowserCommand): Promise<RunnerCommandResult<BrowserCommandName>>;
  /** Close a session's context if it has one (session stopped). Never throws. */
  has?(sessionId: string): boolean;
  closeSession(sessionId: string): Promise<void>;
}

/**
 * Handlers for the `browser.*` runner commands (§4.3, §12.2). Wire `execute` into the
 * runner's command switch for every command where `isBrowserCommand` is true.
 */
export function createBrowserCommandHandlers(deps: BrowserCommandDeps): BrowserCommandHandlers {
  const { manager } = deps;
  const handlers: Handlers = {
    "browser.open": async (c) => {
      const session = await manager.open(c.sessionId, c.url, c.relay);
      // No browser exposes a CDP endpoint (§12.2): the runner's Chromium has no debugging port.
      return { cdpUrl: null, tabs: session.listTabs(), engine: session.engine };
    },
    "browser.handoff": async (c) => {
      const session = await manager.handoff(c.sessionId, c.tabs, c.cookies);
      return { tabs: session.listTabs() };
    },
    "browser.navigate": (c) =>
      agent.navigate(manager.get(c.sessionId), c.url, c.tabId, agentOnly(c)),
    "browser.close": async (c) => {
      await manager.closeSession(c.sessionId);
      return {};
    },
    "browser.history": (c) =>
      agent.history(manager.get(c.sessionId), c.action, c.tabId, agentOnly(c)),
    "browser.tabs.list": async (c) => {
      const session = manager.get(c.sessionId);
      const by = agentOnly(c);
      const agentTab = by && session.looks.tabOf(by);
      return {
        tabs: session.listTabs(),
        engine: session.engine,
        dialogs: session.dialogs.list(),
        ...(agentTab ? { agentTab } : {}),
      };
    },
    "browser.tabs.open": async (c) => {
      const session = manager.get(c.sessionId);
      const by = agentOnly(c);
      if (c.url) return agent.openInNewTab(session, c.url, by);
      const tab = await session.openTab();
      if (by) await session.looks.opened(by, tab.tabId, tab.url);
      return { tab };
    },
    "browser.tabs.close": async (c) => {
      const session = manager.get(c.sessionId);
      await session.closeTab(c.tabId);
      const by = agentOnly(c);
      if (by) session.looks.closed(by, c.tabId);
      return {};
    },
    "browser.tabs.activate": async (c) => {
      const session = manager.get(c.sessionId);
      await session.activate(c.tabId);
      const by = agentOnly(c);
      if (by) session.looks.went(by, c.tabId);
      return {};
    },
    "browser.viewport": async (c) => {
      const applied = await manager.setViewport(c.sessionId, {
        width: c.width,
        height: c.height,
        deviceScaleFactor: c.deviceScaleFactor,
      });
      // Native views follow the desktop panel: viewers fit the frames instead.
      return manager.get(c.sessionId).engine === "native" ? { ...applied, fixed: true } : applied;
    },
    "browser.screencast": async (c) => {
      const { quality, maxWidth, maxHeight, maxFps } = c;
      const session = manager.get(c.sessionId);
      if (c.watching) await session.syncViewport();
      const viewers = await session.screencast.watch(c.viewerId, c.watching, {
        quality,
        maxWidth,
        maxHeight,
        maxFps,
      });
      return { viewers };
    },
    "browser.input": async (c) => {
      await manager.get(c.sessionId).dispatchInput(c.input);
      return {};
    },
    "browser.devServer": (c) => manager.openDevServer(c.sessionId, c.port, c.path, agentOnly(c)),
    "browser.snapshot": (c) => snapshot(manager.get(c.sessionId), c, c),
    "browser.find": (c) => find(manager.get(c.sessionId), c, c),
    "browser.click": (c) => {
      const opts = { tabId: c.tabId, button: c.button, doubleClick: c.doubleClick };
      return agent.click(manager.get(c.sessionId), c, c.ref, opts);
    },
    "browser.hover": (c) => agent.hover(manager.get(c.sessionId), c, c.ref, c.tabId),
    "browser.type": (c) => {
      const opts = { tabId: c.tabId, submit: c.submit };
      return agent.type(manager.get(c.sessionId), c, c.ref, c.text, opts);
    },
    "browser.press": (c) => agent.press(manager.get(c.sessionId), c, c.key, c.tabId),
    "browser.mouse": ({ name: _name, sessionId, agent, batch, ...command }) =>
      pointer.mouse(manager.get(sessionId), { agent, batch }, command),
    "browser.select": (c) => forms.select(manager.get(c.sessionId), c, c.ref, c.values, c.tabId),
    "browser.upload": (c) => forms.upload(manager.get(c.sessionId), c, c.ref, c.paths, c.tabId),
    "browser.screenshot": (c) =>
      screenshot(manager.get(c.sessionId), c, c.path, {
        tabId: c.tabId,
        fullPage: c.fullPage,
        ref: c.ref,
        previewHeight: c.previewHeight,
      }),
    "browser.logs": async (c) => {
      const { logs } = manager.get(c.sessionId);
      const kind = c.kind ?? "all";
      const query = { tabId: c.tabId, since: c.since, limit: c.limit, level: c.level };
      return {
        console: kind === "network" ? [] : logs.consoleEntries(query),
        network: kind === "console" ? [] : logs.networkEntries(query),
      };
    },
    "browser.evaluate": (c) =>
      agent.evaluate(manager.get(c.sessionId), c, c.expression, manager.evaluateGuard, c.tabId),
    "browser.wait": async (c) => ({ matched: await agent.wait(manager.get(c.sessionId), c) }),
    "browser.dialog": ({ name: _name, sessionId, ...answer }) =>
      agent.answerDialog(manager.get(sessionId), answer),
  };

  return {
    handlers,
    execute(command) {
      const handler = handlers[command.name] as (c: BrowserCommand) => Promise<never>;
      return handler(command);
    },
    has: (id) => manager.has(id),
    async closeSession(sessionId) {
      if (manager.has(sessionId)) await manager.closeSession(sessionId).catch(() => undefined);
    },
  };
}
