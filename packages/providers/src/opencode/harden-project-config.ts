import type { ProviderCapabilities } from "@codeden/contracts";

/**
 * CodeHarden: OpenCode's use of a project's own config is switched off in this fork for now,
 * held for review by the owner.
 *
 * Off means that nothing reads, expands or passes on a project's `opencode.jsonc`,
 * `opencode.json` or `.opencode/opencode.json[c]` from the project's main checkout
 * (`./project-config`):
 * - the adapter reports `projectModels: false`, so the server answers a project's model list
 *   with the provider's usual one, the web app's pickers never ask for a project's list, and the
 *   runner's `provider.models` answers with the usual list;
 * - a project's list (`./project-models`) is the usual list, made without reading anything;
 * - a session ignores `SessionOptions.projectDir` (`./session`), so its `opencode serve` gets no
 *   project config;
 * - the server's environment never fills in a project config's `{env:…}` values (`./server`).
 * Model lists are made as before (the user's own OpenCode config, from the temp folder), and an
 * OpenCode session still reads the files git tracks in its worktree, as OpenCode does itself.
 */

let use = false;

/** Whether a project's own OpenCode config is used: no, in the product. */
export function hardenUsesProjectConfig(): boolean {
  return use;
}

/** The adapter's capabilities, with `projectModels` off while the project config is unused. */
export function hardenOpenCodeCapabilities(caps: ProviderCapabilities): ProviderCapabilities {
  return use ? caps : { ...caps, projectModels: false };
}

/** The project folder a session may read config from: none while the project config is unused. */
export function hardenProjectDir(projectDir: string | undefined): string | undefined {
  return use ? projectDir : undefined;
}

/**
 * Switch the project config on or off, for the tests of upstream's feature only. Nothing in the
 * product calls this (`test/harden-opencode-project-config.test.ts` checks it).
 */
export function useOpenCodeProjectConfigInTests(on: boolean): void {
  use = on;
}
