import {
  type FactorySetupState,
  type FactorySetupStep,
  PutVisionRequest,
} from "@codeden/contracts";
import { z } from "zod";
import { HARDEN_VISION_ASKS } from "../../../harden/vision-ask";
import { isSettingUp } from "../../../services/den/setting-up";
import { visionVersion } from "../../../services/factory/setup-guide";
import { FACTORY_GUIDE_TOPICS, factoryGuide } from "../../../services/orchestration/factory-guide";
import { type AnyServerTool, defineTool } from "../../define";
import { currentTurn } from "../../transcript";
import { asTool } from "../factory/shared";
import { chooseMissingCi } from "./harden-ci";
import { setAutonomyMode } from "./mode";
import { createGithubRepository } from "./repository";
import { assertUserAsked, beforeGithub, projectOf } from "./shared";

/**
 * Explaining and setting up software and dark factories (§10.1), for the orchestrator, who walks
 * the user through it, and for a project's PM. Every tool calls `FactorySetupService`. Steps that
 * change something need the user's own message behind the turn. Creating a repository
 * (`repository.ts`), whatever lets a factory do more by itself (`mode.ts`) and every change to the
 * vision also need their own answer to a question CodeDen asks, since that turn may have read text
 * anyone wrote.
 */

const projectId = z
  .string()
  .min(1)
  .optional()
  .describe("The project's id (orchestrator only; a PM works on its own project)");

/** `factory_guide`: how factories work, by topic, read only when it is needed. */
export const factoryGuideTool = defineTool({
  name: "factory_guide",
  description:
    "How software factories and dark factories work, in plain words you can repeat to someone new, and the steps to set one up with them. Read `setup` before you walk anyone through setting up a factory, and the topic in question before you explain one, rather than answering from memory.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  alwaysLoad: true,
  input: z.object({ topic: z.enum(FACTORY_GUIDE_TOPICS) }),
  handler: async ({ topic }) => factoryGuide(topic),
});

/** What to do about the next missing step, so the agent needn't work it out. */
const NEXT: Record<FactorySetupStep, string> = {
  vision:
    "Write the vision with the user (factory_guide `vision`): ask your questions, show the draft, then write_vision.",
  git_identity:
    'Git doesn\'t know who the user is. Ask them to run these in a terminal: git config --global user.name "Their name", then git config --global user.email with their address.',
  commit: "Commit what is there with commit_project.",
  github_login:
    "Ask the user to sign in to GitHub themselves (factory_guide `github` says where), then check again. Never ask for a token.",
  repository:
    "Agree on a name and who can see it (suggest private), then create_github_repository.",
  mode: "Agree on a daily budget, then set_autonomy_mode, which asks the user for the final yes.",
};

/** Said until a project without GitHub is a factory: the recommendation, and that it is only one. */
const CHOICE =
  "This project isn't on GitHub, which is recommended but not needed. If you haven't asked yet, recommend it once (factory_guide `github`): for GitHub, sign them in and create_github_repository; otherwise go on without it.";

/** What to do now. A repository that is there but empty is finished, and not by everyone. */
function whatNext({ next, github, tracker }: FactorySetupState, canPush: boolean): string {
  if (!next) return "Everything is in place.";
  if (next === "mode" && tracker === "local") return `${CHOICE} ${NEXT.mode}`;
  if (next !== "repository" || !github.repository) return NEXT[next];
  const unfinished = `The project's \`origin\` is ${github.repository}, but GitHub has none of its commits yet.`;
  return !canPush
    ? `${unfinished} You have no tool to finish that. Tell the user who can: they push it themselves, in a terminal in the project (\`git push -u origin\` and the branch's name), or they ask the orchestrator, who has create_github_repository.`
    : `${unfinished} Finish it with create_github_repository, without another name: it asks the user, then pushes. Say that it only pushes, and creates nothing.`;
}

/** `factory_setup_status`: everything about a project's setup in one call. */
export const factorySetupStatus = defineTool({
  name: "factory_setup_status",
  description:
    "Where a project stands on its way to being a factory, read fresh: git and its commits, the GitHub connection and as whom, the repository, where its work is kept (`tracker`), what checks its changes, the vision, the mode, the budget, how its app is started, and what is missing next with what to do about it. Call it first, and again after each step.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  alwaysLoad: true,
  input: z.object({ projectId }),
  handler: async (input, ctx) =>
    asTool(async () => {
      const id = projectOf(ctx, input.projectId);
      const state = await ctx.services.factorySetup.state(id);
      const canPush = ctx.role !== "pm" || isSettingUp(ctx.services, id);
      const ci = await ctx.services.factorySetup.ci.notice(state.projectId);
      return { ...state, whatNext: whatNext(state, canPush), ...ci };
    }),
});

/** `create_app_project`: an empty project for a new app. */
export const createAppProject = defineTool({
  name: "create_app_project",
  description:
    "Start a new app: a folder of its own with a README, a .gitignore and git, added as a CodeDen project. Use create_project instead for a folder or repository that exists. Nothing is committed yet: write the vision first, then commit_project. Only when the user asks for a new app.",
  roles: ["orchestrator"],
  scope: "global",
  input: z.object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe("The app's name; its folder is named after it"),
    description: z
      .string()
      .trim()
      .max(300)
      .optional()
      .describe("One line about it, for its README"),
    parentDir: z
      .string()
      .min(1)
      .optional()
      .describe("Absolute path of the folder to create it in, only when the user names one"),
  }),
  handler: async (input, ctx) =>
    asTool(async () => {
      assertUserAsked(ctx, "a new project is started");
      const project = await ctx.services.factorySetup.createApp(input);
      return { projectId: project.id, name: project.name, path: project.path };
    }),
});

/** `read_vision`: the project's vision and the version a change has to name. */
export const readVisionTool = defineTool({
  name: "read_vision",
  description:
    "A project's vision file: the text, whether it exists yet (if not, the text is an empty template) and its version, which write_vision needs to change it.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  input: z.object({ projectId }),
  handler: async (input, ctx) =>
    asTool(() => {
      const vision = ctx.services.factory.vision(projectOf(ctx, input.projectId));
      return {
        path: vision.path,
        exists: vision.exists,
        version: vision.exists ? visionVersion(vision.contents) : null,
        contents: vision.contents,
      };
    }),
});

/** `write_vision`: write the vision the user agreed to. */
export const writeVisionTool = defineTool({
  name: "write_vision",
  description: [
    "Save a project's vision, after you showed the user the whole text in the chat and they agreed. It replaces the file, which is their document: to change a vision that exists, read it first with read_vision, keep everything they didn't ask you to change, and pass its version as basedOn. CodeDen refuses it in a turn the user's own message didn't start, and when the file changed since you read it. A text that leaves out or narrows one of its protected areas asks the user: CodeDen shows a question that names what would lose its protection, and saves nothing until they say yes to it. If it returns `pending`, end your turn, and when their answer arrives call this again with the same text and version; `declined` means nothing was saved, and `answer` is what they said. In a GitHub project a save also opens a pull request the user merges.",
    HARDEN_VISION_ASKS,
  ].join(" "),
  roles: ["orchestrator", "pm"],
  scope: "session",
  input: z.object({
    projectId,
    contents: PutVisionRequest.shape.contents.describe(
      "The whole file in Markdown, with the headings from factory_guide `vision`",
    ),
    basedOn: z.string().optional().describe("The version read_vision gave, when a vision exists"),
  }),
  handler: async (input, ctx) =>
    asTool(async () => {
      const { services, sessionId, signal } = ctx;
      assertUserAsked(ctx, "a vision is written");
      const id = projectOf(ctx, input.projectId);
      const turn = { sessionId, ...currentTurn(services, sessionId) };
      const result = await services.factorySetup.changeVision(id, input, turn, signal);
      if (result.status !== "written") return result;
      const { status, vision, replaced, unprotected } = result;
      return {
        status,
        path: vision.path,
        replaced,
        understood: vision.parsed,
        ...(vision.pr ? { pullRequest: vision.pr.url } : {}),
        ...(vision.shareError ? { notOnGithub: vision.shareError } : {}),
        ...(unprotected.length ? { noLongerProtected: unprotected } : {}),
      };
    }),
});

/** `commit_project`: the first commit, or the vision in a project that has commits. */
export const commitProject = defineTool({
  name: "commit_project",
  description:
    "Make a project's first commit, of everything in its folder that git doesn't ignore, as the user (their own git name and email). In a project that has commits already it commits the vision file only. It refuses, and names them, when files look like secrets. It also refuses a project with Git LFS or another filter that changes files on their way into git: the user commits and pushes that one themselves, then you check the status and go on. Nothing leaves the computer.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  isAvailable: beforeGithub,
  input: z.object({ projectId }),
  handler: async (input, ctx) =>
    asTool(async () => {
      assertUserAsked(ctx, "a commit is made");
      const made = await ctx.services.factorySetup.commit(projectOf(ctx, input.projectId));
      return { ...made, files: made.files.slice(0, 20), fileCount: made.files.length };
    }),
});

export const factorySetupTools: AnyServerTool[] = [
  factoryGuideTool,
  factorySetupStatus,
  createAppProject,
  readVisionTool,
  writeVisionTool,
  commitProject,
  createGithubRepository,
  setAutonomyMode,
  chooseMissingCi,
];
