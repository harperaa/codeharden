import { HARDEN_REQUIRE_CI_LABEL } from "@codeden/contracts";
import { z } from "zod";
import { defineTool } from "../../define";
import { currentTurn } from "../../transcript";
import { asTool } from "../factory/shared";
import { assertUserAsked, projectOf } from "./shared";

/**
 * `choose_missing_ci` (CodeHarden, `harden/factory-setup-ci.ts`): a factory that requires CI in a
 * project that has none. CodeDen shows the user the two ways out; only their own answer turns
 * "Require CI" off.
 */
export const chooseMissingCi = defineTool({
  name: "choose_missing_ci",
  description: `When factory_setup_status or set_autonomy_mode says that a factory's project has no CI (\`ci\`), or a pull request stopped for that reason: ask the user what to do. CodeDen shows a card with two ways out, adding a CI workflow as the factory's first issue or turning "${HARDEN_REQUIRE_CI_LABEL}" off for this project, so don't ask in the chat as well. \`turned_off\`: it is off now; a pull request that already stopped still needs a retry. \`add_ci\`: do what \`next\` says. \`declined\`: nothing changed, and \`answer\` is what they said. \`pending\`: the card waits in their inbox, so end your turn, and call this again when their answer arrives.`,
  roles: ["orchestrator", "pm"],
  scope: "session",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("The project's id (orchestrator only; a PM works on its own project)"),
  }),
  handler: async (input, ctx) =>
    asTool(async () => {
      const { services, sessionId, signal } = ctx;
      assertUserAsked(ctx, "the CI setting is proposed");
      const id = projectOf(ctx, input.projectId);
      const turn = { sessionId, ...currentTurn(services, sessionId) };
      return services.factorySetup.ci.choose(id, turn, signal);
    }),
});
