import {
  type BrowserDialog,
  BrowserDialogId,
  DIALOG_TIMEOUT_MS,
  MAX_DIALOG_TEXT,
} from "@codeden/contracts";
import { z } from "zod";
import { browserAgent } from "../browser-agent";
import { defineTool } from "../define";
import { actionReply, describeDialog } from "./browser-result";

/**
 * `browser_dialog` (§12.2): answer the alert, confirm or prompt a page opened. The page is paused
 * until somebody answers: the agent here, or the user in the browser panel.
 */

const minutes = Math.round(DIALOG_TIMEOUT_MS / 60_000);

function answered(dialog: BrowserDialog, input: { accept: boolean; promptText?: string }): string {
  if (!input.accept) return `Dismissed the ${describeDialog(dialog)} (Cancel).`;
  if (dialog.type !== "prompt") return `Accepted the ${describeDialog(dialog)}.`;
  return `Accepted the ${describeDialog(dialog)} with "${input.promptText ?? dialog.defaultValue ?? ""}".`;
}

export const browserDialog = defineTool({
  name: "browser_dialog",
  description: `Answer an alert, confirm or prompt dialog (or "Leave this page?") open in your browser. The page is paused until it is answered: a click, key or mouse action that opens one says so in its result, and browser_snapshot shows it, each with the dialog's dialogId. accept: true is OK (or Leave), false is Cancel; promptText is what a prompt returns (default: its own default text). The user may answer it in the browser panel first: then the call fails, and only that dialog is ever answered, never one the page opened after it. Unanswered dialogs are dismissed after ${minutes} minutes.`,
  roles: ["agent"],
  scope: "session",
  input: z.object({
    dialogId: BrowserDialogId.describe(
      "The dialogId from the result or snapshot that showed the dialog, e.g. d3fa9c21b",
    ),
    accept: z.boolean().describe("true: OK (Leave); false: Cancel"),
    promptText: z
      .string()
      .max(MAX_DIALOG_TEXT)
      .optional()
      .describe("prompt only: the text it returns"),
  }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const { dialog, next, changes } = await services.browser.agentCommand({
      name: "browser.dialog",
      sessionId,
      ...(await browserAgent(ctx)),
      ...input,
      by: "agent",
    });
    return actionReply(answered(dialog, input), { dialog: next, changes });
  },
});
