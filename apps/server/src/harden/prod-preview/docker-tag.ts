import { HARDEN_PREVIEW_ID_ENV } from "@codeden/contracts";

/**
 * The Docker runner image's tag. In a prod preview (`HARDEN_PREVIEW_ID_ENV` set) the tag is the
 * version with the preview's own id, `<version>-preview-<id>`: a build from a branch carries the
 * same version as the installed app, and under one tag its runner would replace the installed
 * app's image. Any other server keeps the version alone.
 */
export function hardenRunnerImageTag(
  version: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const id = env[HARDEN_PREVIEW_ID_ENV];
  return id && /^[a-f0-9]{12}$/.test(id) ? `${version}-preview-${id}` : version;
}
