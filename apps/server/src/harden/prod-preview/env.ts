import { previewEnv } from "@codeden/providers";

/**
 * The environments of a prod preview's processes (`docs/codeharden-prod-preview.md`, "The
 * credentials option"). Install and build never get anything that carries a credential: they get
 * only the variables below, named one by one, whatever the tick says. The built server's start
 * gets the same, unless the credentials tick is on: then it gets the environment the app gives
 * its own sessions (the person's, minus the app's own variables).
 */

/** Variables a build needs and that carry no credential: paths, locale, terminal, tool homes. */
const ALLOWED = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LANGUAGE",
  "TERM",
  "COLORTERM",
  "TZ",
  "NVM_DIR",
  "NVM_BIN",
  "PNPM_HOME",
  "COREPACK_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "__CF_USER_TEXT_ENCODING",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
]);

/** `LC_*` locale variables are allowed too. */
const allowed = (name: string) => ALLOWED.has(name) || /^LC_[A-Z]+$/.test(name);

/** Only the allowed variables of `base`, then `extra` on top. */
export function allowlistEnv(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && allowed(name)) env[name] = value;
  }
  return { ...env, ...extra };
}

/** The environment of each step of a preview. */
export function previewEnvs(input: {
  base: NodeJS.ProcessEnv;
  credentials: boolean;
  /** The preview's own variables (its secrets mode, parent, id and home). */
  preview: Record<string, string>;
  /** An empty GitHub CLI config folder: no `gh` sign-in. */
  emptyGh: string;
  /**
   * An empty folder for zsh's startup files (`ZDOTDIR`): a zsh that an install or build script
   * starts reads its `.zshenv` there, not yours, so nothing your profile exports reaches it. The
   * steps themselves start with no shell at all (`StepCommand`).
   */
  emptyShell: string;
}): { build: NodeJS.ProcessEnv; start: NodeJS.ProcessEnv } {
  const noCredentials = { ...input.preview, GH_CONFIG_DIR: input.emptyGh };
  const build = allowlistEnv(input.base, {
    GH_CONFIG_DIR: input.emptyGh,
    ZDOTDIR: input.emptyShell,
  });
  const start = input.credentials
    ? previewEnv(input.preview, input.base)
    : allowlistEnv(input.base, noCredentials);
  return { build, start };
}
