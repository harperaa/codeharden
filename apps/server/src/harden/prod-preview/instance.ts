import { join } from "node:path";
import {
  HARDEN_PREVIEW_HOME_ENV,
  HARDEN_PREVIEW_ID_ENV,
  type ProviderInfo,
} from "@codeden/contracts";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../../json-file";
import { badRequest, conflict } from "../../services/errors";

/**
 * Inside a prod preview: which projects may work from GitHub by themselves
 * (`docs/codeharden-prod-preview.md`, "Duplicate background work"). The installed app works on
 * the same repositories, so in a preview every project starts held: its GitHub isn't polled, and
 * no notice wakes or starts its project manager. A person turns a project's automatic work on in
 * the preview's Settings › Dev previews; the list is in the preview's own home. Any other server
 * holds nothing.
 */

/** The file in the preview's home that lists the projects a person turned automatic work on for. */
export const PREVIEW_PROJECTS_FILE = "harden-preview-projects.json";

const Released = z.object({ released: z.array(z.string()) });

/** This server is a prod preview: the preview's home, else null. */
export function previewHome(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!env[HARDEN_PREVIEW_ID_ENV]) return null;
  const home = env[HARDEN_PREVIEW_HOME_ENV];
  return home ? home : null;
}

/** The projects whose automatic work is on in this preview (none when the file can't be read). */
export function releasedProjects(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = previewHome(env);
  if (!home) return [];
  const parsed = Released.safeParse(readJsonFile(join(home, PREVIEW_PROJECTS_FILE)));
  return parsed.success ? parsed.data.released : [];
}

/**
 * Whether a project's automatic work from GitHub is held: true in a preview (a preview id without
 * a home holds too) until a person turned it on there; false in any other server.
 */
export function hardenPreviewHolds(
  projectId: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!projectId || !env[HARDEN_PREVIEW_ID_ENV]) return false;
  return !releasedProjects(env).includes(projectId);
}

/**
 * Whether the orchestrator's automatic wakes are held: in every prod preview. Notices for it wait;
 * what a person sends it runs as usual. A preview's projects are the installed app's projects,
 * and an orchestrator woken by a notice could start their managers.
 */
export function hardenPreviewHoldsOrchestrator(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[HARDEN_PREVIEW_ID_ENV]);
}

/**
 * In a prod preview, an orchestrator's `message_pm` and `ask_pm` for a held project are refused
 * unless the turn is one a person started (`humanLed`): they would start that project's manager,
 * which acts on the same repositories as the installed app's.
 */
export function hardenPreviewAssertOrchestration(
  projectId: string,
  humanLed: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (humanLed || !hardenPreviewHolds(projectId, env)) return;
  throw conflict(
    "This app is a prod preview, and this project's automatic work from GitHub is off here: its project manager starts only when the person asks for it in this conversation, or after they turn the project's automatic work on in Settings › Dev previews.",
    "prod_preview_held",
  );
}

/**
 * Why a session can't run on `provider` in a prod preview, or null. The preview keeps its agents
 * away from the installed app's home with the approval classifier, so only a provider that puts
 * every tool call to it may run there (`capabilities.hardenClassifiesEveryCall`, never decided by
 * provider id). A provider the runner hasn't reported yet is refused too. Null outside a preview.
 */
export function hardenPreviewProviderRefusal(
  provider: ProviderInfo | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!env[HARDEN_PREVIEW_ID_ENV]) return null;
  if (!provider) return "In a prod preview a session starts only once its provider is ready.";
  if (provider.capabilities.hardenClassifiesEveryCall === true) return null;
  return `${provider.displayName} can't run in a prod preview: some of its tool calls run without the app's approval check, which is what keeps a preview's agents away from your installed app. Choose a provider whose every tool call goes through it.`;
}

/** `hardenPreviewProviderRefusal` as a refused request. */
export function hardenPreviewAssertProvider(
  provider: ProviderInfo | undefined,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const why = hardenPreviewProviderRefusal(provider, env);
  if (why) throw badRequest(why, "prod_preview_provider");
}

/** Turn a project's automatic work on or off in this preview. */
export function setProjectAutomatic(
  projectId: string,
  automatic: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const home = previewHome(env);
  if (!home) throw new Error("This app isn't a prod preview.");
  const others = releasedProjects(env).filter((id) => id !== projectId);
  writeJsonFile(
    join(home, PREVIEW_PROJECTS_FILE),
    { released: automatic ? [...others, projectId] : others },
    0o600,
  );
}
