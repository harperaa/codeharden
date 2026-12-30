import { RepositoryName, RepositoryOwner, RepositoryVisibility } from "@codeden/contracts";
import { z } from "zod";
import { defineTool } from "../../define";
import { currentTurn } from "../../transcript";
import { asTool } from "../factory/shared";
import { assertUserAsked, beforeGithub, projectOf } from "./shared";

/**
 * `create_github_repository`: propose the project's GitHub repository to the user. The tool never
 * creates one on the agent's word: CodeDen shows the user a question with the exact name, who can
 * see it and what is pushed (`setup-repository.ts`), and creates it only on their own yes to that.
 */
export const createGithubRepository = defineTool({
  name: "create_github_repository",
  description:
    "Create the project's GitHub repository and push its commits, once the user says yes. Calling this asks them: CodeDen shows a question with the exact owner/name, the visibility and what is pushed, and only their answer to it creates anything, so don't ask for a second yes in the chat. Suggest a private repository. If it returns `pending`, the question waits in their inbox: end your turn, and when their answer arrives call this again with the same values. If it returns `declined`, nothing was created: `answer` is what they said, and a different name or visibility is a new question. A repository that is there already, from a try that was cut off or as the project's `origin`, is only pushed to: the result then has `isNew: false`, so don't say you created it. It refuses when files that look like secrets would be pushed, and a project with Git LFS or another filter that changes files on their way into git: the user makes that repository and pushes to it themselves, then you check the status and go on.",
  roles: ["orchestrator", "pm"],
  scope: "session",
  isAvailable: beforeGithub,
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("The project's id (orchestrator only; a PM works on its own project)"),
    name: RepositoryName.optional().describe("Default: the project folder's name"),
    visibility: RepositoryVisibility.default("private").describe(
      "public only when the user wants anyone to see the code",
    ),
    owner: RepositoryOwner.optional().describe(
      "An organization, when the user names one; default: their own account",
    ),
  }),
  handler: async (input, ctx) =>
    asTool(async () => {
      const { services, sessionId, signal } = ctx;
      assertUserAsked(ctx, "a repository is proposed");
      const project = projectOf(ctx, input.projectId);
      const turn = { sessionId, ...currentTurn(services, sessionId) };
      return services.factorySetup.requestRepository(project, input, turn, signal);
    }),
});
