import { isFactoryMode } from "@codeden/contracts";
import type { AppServices } from "../container";

/**
 * Whether a project was started in the Den and is no factory yet: then its project manager sets it
 * up with the person (`DenSettings.settingUp`).
 */
export function isSettingUp(
  {
    settings,
    projects,
  }: {
    settings: Pick<AppServices["settings"], "get">;
    projects: Pick<AppServices["projects"], "list">;
  },
  projectId: string,
): boolean {
  if (!settings.get().den.settingUp.includes(projectId)) return false;
  return projects.list().some((p) => p.id === projectId && !isFactoryMode(p.autonomyMode));
}
