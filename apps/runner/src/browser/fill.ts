import { setTimeout as delay } from "node:timers/promises";
import type { ElementHandle } from "playwright-core";
import type { Doc, Documents } from "./documents";

/**
 * Replacing the text of a field for an agent (§12.2), from inside the field's own document
 * (`page-side.ts`): when that document has gone, nothing is typed anywhere, and what has the
 * focus elsewhere on the page doesn't matter. The page sees the events of typing over a selection.
 */

/** Editors hear of a new selection in an event of its own, some a tenth of a second later. */
const SELECTION_MS = 120;

/** Wait until the element can be typed into. When it can't, say why as Playwright's log does. */
async function editable(el: ElementHandle): Promise<void> {
  try {
    await el.waitForElementState("editable");
  } catch (error) {
    const why = !(await el.isVisible())
      ? "visible"
      : !(await el.isEnabled())
        ? "enabled"
        : "editable";
    if (error instanceof Error) error.message += `\n  - element is not ${why}`;
    throw error;
  }
}

/** Replace the field's text. Throws Playwright's own errors, with what the element waited for. */
export async function fill(
  documents: Documents,
  { doc, node, el }: { doc: Doc; node: string; el: ElementHandle },
  text: string,
): Promise<void> {
  const kind = await documents.in(doc, "kind", { node, text });
  // Dates, colours, sliders: set in the page as well. What can't be filled says so.
  if (kind === "other") return el.fill(text);
  await editable(el);
  if (kind === "editor") {
    await documents.in(doc, "selectAll", { node });
    await delay(SELECTION_MS);
    await documents.in(doc, "insert", { node, text });
    return;
  }
  if (await documents.in(doc, "replace", { node, text })) return;
  throw new Error(
    "the field didn't take the text, because the page moved the focus away from it. Click it with browser_click, then type without a ref",
  );
}
