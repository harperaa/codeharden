import { AUTONOMY_MODES, isFactoryMode } from "@codeden/contracts";
import { z } from "zod";
import {
  hardenModeNamed,
  NAMED_CHANGE_ASKS_NOTHING,
} from "../../../harden/owner-grants/factory-asks";
import { defineTool } from "../../define";
import { currentTurn } from "../../transcript";
import { asTool } from "../factory/shared";
import { assertUserAsked, projectOf } from "./shared";

/**
 * `set_autonomy_mode`: who finds work, who merges and the daily budget. For anything that lets the
 * project do more by itself the tool only proposes: CodeDen shows the user a question that says
 * exactly what will be on (`setup-mode.ts`), and switches it only on their own yes to that.
 */
export const setAutonomyMode = defineTool({
  name: "set_autonomy_mode",
  description: [
    "Switch a project's autonomy mode (`manual`, `assisted`, `software_factory`, `dark_factory`; factory_guide `modes`), its auto-merge or its daily budget. Only when the user asked for it in their own message. Taking a project out of manual mode, turning a factory on, going to a dark factory, turning auto-merge on and raising the budget ask the user: CodeDen shows a question that says exactly what will be on, and only their answer to it switches anything, so don't ask for a second yes in the chat. If it returns `pending`, the question waits in their inbox: end your turn, and when their answer arrives call this again with the same values. If it returns `declined`, nothing changed: `answer` is what they said. Going down the ladder, turning auto-merge off and lowering the budget happen at once. A factory mode needs a GitHub repository, a vision and a daily budget: agree on the budget first and pass it. Leave autoMerge out unless they asked for it: then it starts off and they merge every pull request. Say afterwards what is on, the budget and how to stop it.",
    NAMED_CHANGE_ASKS_NOTHING,
  ].join(" "),
  roles: ["orchestrator", "pm"],
  scope: "session",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("The project's id (orchestrator only; a PM works on its own project)"),
    mode: z.enum(AUTONOMY_MODES).describe("The mode it should be in; the current one to keep it"),
    dailyBudgetUsd: z
      .number()
      .positive()
      .optional()
      .describe("The daily budget in USD the user agreed to: once it is spent, nothing new starts"),
    autoMerge: z
      .boolean()
      .optional()
      .describe("true only when the user asked for merging without them; false turns it off"),
  }),
  handler: async (input, ctx) =>
    asTool(async () => {
      const { services, sessionId, signal } = ctx;
      const id = projectOf(ctx, input.projectId);
      const named = hardenModeNamed(ctx, id, input);
      if (!named) assertUserAsked(ctx, "the mode is switched");
      const usd = input.dailyBudgetUsd;
      const result = await services.factorySetup.switchMode(
        id,
        {
          mode: input.mode,
          autoMerge: input.autoMerge,
          ...(usd === undefined ? {} : { dailyBudget: { usd } }),
        },
        { sessionId, ...currentTurn(services, sessionId) },
        signal,
        named !== null,
      );
      if (result.status !== "switched") return result;
      named?.inform();
      const { status, mode, limits } = result;
      if (!isFactoryMode(mode)) return { status, mode };
      const stopped =
        services.projects.get(id).killSwitch || services.settings.get().factory.killSwitch;
      return {
        status,
        mode,
        dailyBudget: limits.dailyBudget,
        autoMerge: limits.autoMerge,
        agentsAtOnce: limits.maxConcurrentSessions,
        ...(stopped
          ? { note: "The kill switch is on, so nothing runs until the user releases it." }
          : {}),
        ...(await services.factorySetup.ci.notice(id)),
      };
    }),
});
