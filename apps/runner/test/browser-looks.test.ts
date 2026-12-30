import { UNKNOWN_BROWSER_AGENT } from "@codeden/contracts";
import type { ElementHandle } from "playwright-core";
import { describe, expect, it } from "vitest";
import { Acting } from "../src/browser/acting";
import { clickElement } from "../src/browser/agent";
import { fill } from "../src/browser/fill";
import { Looks } from "../src/browser/looks";
import type { BrowserSession } from "../src/browser/session";
import { FakeTab } from "./fake-browser-page";

/** The rule that keeps an agent's input out of pages it hasn't seen. */

const BANK = "https://bank.example/login";
const EVIL = "https://evil.example/";
const PAGE = '- textbox "Pin" [active] [ref=e2]\n- button "Pay" [ref=e3]';
const AT = { x: 10, y: 10 };

function browser(...urls: string[]) {
  const tabs = new Map(urls.map((_, i) => [`t${i + 1}`, new FakeTab()]));
  let active = "t1";
  const open = () => [...tabs].filter(([, tab]) => !tab.closed).map(([tabId]) => tabId);
  const tab = (id = active) => tabs.get(id) as FakeTab;
  const looks = new Looks({
    page: (id) => tab(id).page,
    tabId: (id = active) => id,
    listTabs: () => open().map((tabId) => ({ tabId, active: tabId === active })),
    reopened: false,
  });
  const acting = new Acting(looks, (id) => tab(id).page);
  for (const [i, url] of urls.entries()) {
    looks.watch(tab(`t${i + 1}`).page);
    tab(`t${i + 1}`).goTo(url);
  }
  return {
    looks,
    acting,
    tab,
    show: (id: string) => {
      active = id;
    },
    /** What an agent is told of a tab: all of it, or only the lines with `only`. */
    async look(tabId = "t1", by = {}, only = "") {
      const frames = tab(tabId).embedded.map((_, i) => `- button "In" [ref=f${i + 1}e1]`);
      const { text, tell } = await looks.read(by, tabId, async () => [PAGE, ...frames].join("\n"));
      const shown = text
        .split("\n")
        .filter((line) => line.includes(only))
        .join("\n");
      tell(shown);
      return shown;
    },
    keys: async (by = {}, tabId?: string, text = "x") => {
      const id = looks.tabForInput(by, tabId);
      const keys = [...text].map((char) => () => tab(id).key(char));
      await acting.keys(by, id, keys);
    },
    click: () => acting.point({}, "t1", AT, (doc, delivery) => delivery.click(tab("t1").page, doc)),
  };
}

describe("an agent only acts in the document it last looked at", () => {
  it("sends nothing to a site it hasn't seen, and goes on within the one it has", async () => {
    const { acting, tab, look, keys } = browser(BANK);
    await expect(keys()).rejects.toThrow("you haven't seen it yet, so nothing was typed");
    await look();
    await keys();
    tab().goTo("https://bank.example/step-2");
    await keys();
    expect(tab().main.document.got).toEqual(["x"]);

    tab().goTo(EVIL);
    const told = /went to evil\.example \(it was bank\.example\) since you last read it\. Nothing/;
    await expect(keys()).rejects.toThrow(told);
    await expect(acting.script({}, "t1", async () => "ran")).rejects.toThrow(told);
    expect(tab().main.document.got).toEqual([]);
    await look();
    await keys();
  });

  it("lets a ref die with its document, whatever is read there next", async () => {
    const { looks, tab, look } = browser(BANK, EVIL);
    await look("t1");
    expect(await look("t2")).toContain("[ref=t2e2]");
    // Plain refs are the first tab's, also after reading another.
    expect(looks.tabForRef("e2")).toBe("t1");
    expect((await looks.docOf({}, "e2")).raw).toBe("e2");
    expect(() => looks.tabForRef("e2", "t2")).toThrow("e2 is in tab t1, not in t2");

    tab("t1").goTo("https://bank.example/step-2");
    await expect(looks.docOf({}, "e2")).rejects.toThrow("loaded another page of bank.example");
    // Only what was shown of the new page counts: a search showed e3, so the old e2 stays dead.
    await look("t1", {}, "Pay");
    await expect(looks.docOf({}, "e2")).rejects.toThrow("isn't among the elements you were shown");
    expect((await looks.docOf({}, "e3")).raw).toBe("e3");
    // Another site in the same place never gets the same refs.
    tab("t1").goTo(EVIL);
    expect(await look("t1")).toContain("[ref=f1e2]");
    await expect(looks.docOf({}, "e3")).rejects.toThrow("went to evil.example");
  });

  it("keeps agents that share a browser apart", async () => {
    const { looks, tab, look, keys } = browser(BANK, EVIL);
    const [a, b] = [{ agent: "a" }, { agent: "b" }];
    await look("t1", a);
    await look("t2", b);
    expect(looks.tabForInput(a, undefined)).toBe("t1");
    expect(looks.tabForInput(b, undefined)).toBe("t2");
    // One agent's look at the new site is not the other's.
    tab("t1").goTo(EVIL);
    await look("t1", b);
    await expect(keys(a)).rejects.toThrow("went to evil.example");
    // One that can't be told from the others gets no keys through at all.
    await expect(keys({ agent: UNKNOWN_BROWSER_AGENT })).rejects.toThrow("Several agents");
  });

  it("stays in its tab when another closes, and says so when its own did", async () => {
    const { looks, tab, look, keys, show } = browser(BANK, EVIL, EVIL);
    await look("t3");
    await look("t1");
    show("t2");
    tab("t3").closed = true;
    looks.closed({}, "t3");
    expect(looks.tabForInput({}, undefined)).toBe("t1");
    tab("t1").closed = true;
    await expect(keys()).rejects.toThrow("Tab t1, where you last worked, has closed");
    // Told about it by its own action, its keys go to the tab in front, which it hasn't read.
    looks.acted({}, "t1", true);
    await expect(keys()).rejects.toThrow("Tab t2 shows evil.example, and you haven't seen it yet");
  });

  it("counts what a batch reads only once the batch has answered", async () => {
    const { tab, look, keys } = browser(BANK);
    await look();
    tab().goTo(EVIL);
    const step = { batch: "b1" };
    await look("t1", step);
    await expect(keys(step)).rejects.toThrow("went to evil.example");
    await keys();
  });

  it("types key by key, and stops at the first that would reach another site", async () => {
    const { tab, look, keys } = browser(BANK);
    await look();
    const bank = tab().main.document;
    let count = 0;
    tab().before = () => {
      if (++count === 4) tab().goTo(EVIL, { asked: false });
    };
    // The fourth is on its way when the page changes: it is reported, and nothing follows it.
    await expect(keys({}, "t1", "secret")).rejects.toThrow(/^Stopped after 3 of 6 characters\./);
    expect(bank.got.join("")).toBe("sec");
    expect(tab().main.document.got).toEqual(["r"]);
  });

  it("clicks nothing in a frame that took another's place, not even one of a known site", async () => {
    const { tab, look, click } = browser(EVIL);
    const frame = tab().embed("https://bank.example/help");
    await look();
    tab().under = frame;
    expect((await click()).url).toBe("https://bank.example/help");
    // Swapped before the click, and then between the check and the press.
    const swap = () => tab().goTo("https://bank.example/confirm", { frame, asked: false });
    swap();
    await expect(click()).rejects.toThrow("isn't in the page you last looked at. Nothing was");
    expect(frame.document.got).toEqual([]);
    await look();
    tab().before = (input) => {
      if (input === "down") swap();
    };
    await expect(click()).rejects.toThrow("A frame in tab t1");
    expect(frame.document.got).toEqual([]);
  });

  it("clicks an element exactly once, whatever the page does as it is pressed", async () => {
    const { looks, acting, tab, look } = browser(BANK);
    await look();
    const { doc } = await looks.docOf({}, "e3");
    // All that is asked of Playwright: it has no `click` here, not even a trial one.
    const el = {
      isVisible: async () => true,
      isEnabled: async () => true,
      waitForElementState: async () => undefined,
      scrollIntoViewIfNeeded: async () => undefined,
    } as unknown as ElementHandle;
    const aim = { at: "element", ref: "e3", doc } as const;
    const aimed = { tabId: "t1", page: tab().page, el, node: "n", aim };
    const session = { looks, acting, actionTimeoutMs: 1_000 } as unknown as BrowserSession;
    await clickElement(session, aimed);
    expect(tab().sent).toEqual(["move", "down", "up"]);
    expect(tab().main.document.got).toEqual(["click"]);

    // The page moves it away at the last moment: the press is let go beside it, and not repeated.
    tab().sent.length = 0;
    tab().missing = true;
    await expect(clickElement(session, aimed)).rejects.toThrow("the click was not finished");
    expect(tab().sent.filter((input) => input === "down")).toEqual(["down"]);
    expect(tab().main.document.got).toEqual(["click"]);

    // It leaves because of the press: an agent that is told this failed would do it again.
    tab().missing = false;
    tab().before = (input) => {
      if (input === "down") queueMicrotask(() => tab().goTo("https://bank.example/thanks"));
    };
    await clickElement(session, aimed);
    expect(tab().main.document.got).toEqual([]);
  });

  it("types nothing into a frame that took the focus, until the agent has seen that", async () => {
    const { tab, look, keys, click } = browser(BANK);
    const ad = tab().embed("https://ads.example/");
    await look();
    await click();
    tab().focus = ad;
    await expect(keys({}, "t1", "hunter2")).rejects.toThrow("The keyboard moved to another part");
    expect(ad.document.got).toEqual([]);
    // Halfway through, at most the key that was on its way, and never silently.
    tab().focus = tab().main;
    let count = 0;
    tab().before = () => {
      if (++count === 3) tab().focus = ad;
    };
    await expect(keys({}, "t1", "hunter2")).rejects.toThrow(/^Stopped after 2 of 7 characters\./);
    expect(ad.document.got).toEqual(["n"]);
  });

  it("puts text into an editor in its own document, wherever the focus is", async () => {
    const { looks, tab, look } = browser(BANK);
    const ad = tab().embed("https://ads.example/");
    await look();
    const { doc } = await looks.docOf({}, "e2");
    const el = { waitForElementState: async () => undefined } as unknown as ElementHandle;
    tab().focus = ad;
    await fill(looks.documents, { doc, node: "n", el }, "secret");
    expect(tab().main.document.got).toEqual(["secret"]);

    tab().goTo(EVIL);
    await expect(fill(looks.documents, { doc, node: "n", el }, "secret")).rejects.toThrow();
    expect([...tab().main.document.got, ...ad.document.got]).toEqual([]);
  });
});
