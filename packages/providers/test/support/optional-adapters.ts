import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ProviderAdapter } from "../../src/adapter";

/**
 * Providers that upstream adds or removes between versions, loaded only when the tree has them:
 * the Gemini CLI until upstream 0.8, the Antigravity CLI from upstream 0.8 on. A fork test that
 * names them statically wouldn't compile on one side of a sync, so it asks for them here.
 */
export const OPTIONAL_ADAPTERS = [
  { id: "gemini", file: "../../src/gemini/adapter.ts", export: "GeminiAdapter" },
  { id: "antigravity", file: "../../src/antigravity/adapter.ts", export: "AntigravityAdapter" },
] as const;

export type OptionalAdapterId = (typeof OPTIONAL_ADAPTERS)[number]["id"];

/** Whether this tree has the provider's adapter. */
export function hasAdapter(id: OptionalAdapterId): boolean {
  const entry = OPTIONAL_ADAPTERS.find((a) => a.id === id);
  return !!entry && existsSync(fileURLToPath(new URL(entry.file, import.meta.url)));
}

/** A module of the tree by its path from this folder, when the file exists. */
export async function optionalModule(file: string): Promise<Record<string, unknown> | null> {
  const url = new URL(file, import.meta.url);
  if (!existsSync(fileURLToPath(url))) return null;
  return (await import(/* @vite-ignore */ url.href)) as Record<string, unknown>;
}

/** Every optional provider's adapter this tree has, made with its defaults. */
export async function optionalAdapters(): Promise<ProviderAdapter[]> {
  const found: ProviderAdapter[] = [];
  for (const entry of OPTIONAL_ADAPTERS) {
    const mod = await optionalModule(entry.file);
    const Adapter = mod?.[entry.export] as (new () => ProviderAdapter) | undefined;
    if (Adapter) found.push(new Adapter());
  }
  return found;
}
