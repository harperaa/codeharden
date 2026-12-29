import { foldName, isInsidePath } from "@codeden/providers";
import { realPathOrNull } from "./real-path-guard";

/**
 * CodeHarden's check that a new folder isn't created in the app's own home, for the folder
 * picker's "New folder" (`services/files/fs-browser.ts`, `createDirectory`). Upstream compares the
 * two paths exactly; here they are compared the way the file system compares names.
 */

/**
 * True when `folder` is the app's home `home` or inside it. Both are resolved first, links
 * followed and in the case the disk has them (a missing one through its nearest existing folder),
 * and compared in folded form where names ignore case (macOS and Windows). Also true when either
 * can't be resolved (a broken link or a loop): nothing is created where that isn't known.
 */
export function hardenInsideHome(
  home: string,
  folder: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const realHome = realPathOrNull(home);
  const real = realPathOrNull(folder);
  if (realHome === null || real === null) return true;
  const folds = platform === "darwin" || platform === "win32";
  const compared = (path: string) => (folds ? foldName(path) : path);
  return isInsidePath(compared(realHome), compared(real), platform);
}
