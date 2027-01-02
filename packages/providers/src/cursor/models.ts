import type { ModelInfo } from "@codeden/contracts";
import type { AcpModel } from "../acp/config";
import { DEFAULT_MODEL_ID } from "../util/model";

const CONFIGURED_MODEL = "The model selected in Cursor's CLI (Cursor's own default)";

/**
 * Until Cursor has listed its models, one entry that leaves the choice to the CLI's own
 * setting. `note` says why the real list is missing when discovery failed.
 */
export function fallbackCursorModels(note?: string): ModelInfo[] {
  return [
    {
      id: DEFAULT_MODEL_ID,
      label: "Default",
      description: note ? `${CONFIGURED_MODEL}. ${note}` : CONFIGURED_MODEL,
      efforts: [],
      isDefault: true,
    },
  ];
}

/** The family of a session model id: `composer-2.5[fast=true]` → `composer-2.5`. */
function familyOf(id: string): string {
  const at = id.indexOf("[");
  return at === -1 ? id : id.slice(0, at);
}

/**
 * The id CodeDen lists for a model the session reported. `--list-models` uses `auto` and
 * `composer-2.5`; `session/new` reports `default[]` and `composer-2.5[fast=true]`. Older
 * Claude names are version-first on the CLI (`claude-4.6-sonnet-high`) and tier-first in
 * the session (`claude-sonnet-4-6[...]`).
 */
export function listedModelId(id: string): string {
  const family = familyOf(id);
  if (family === "default") return "auto";
  // CLI 2026.11 lists Claude 4 / 4.5 / 4.6 as version-first; 4.7 and 4.8 stay tier-first.
  const swapped = /^claude-(sonnet|opus|haiku)-(4|4-5|4-6)$/.exec(family);
  if (swapped?.[1] && swapped[2]) {
    return `claude-${swapped[2].replaceAll("-", ".")}-${swapped[1]}`;
  }
  return family;
}

/** Listed ids that name the same model as a session family, including CLI aliases. */
function aliasesOf(id: string): string[] {
  const out = new Set<string>([id, listedModelId(id)]);
  if (id.startsWith("cursor-")) out.add(id.slice("cursor-".length));
  const swapped = /^claude-(\d+(?:\.\d+)*)-(sonnet|opus|haiku)(.*)$/.exec(id);
  if (swapped?.[1] && swapped[2]) {
    out.add(`claude-${swapped[2]}-${swapped[1].replaceAll(".", "-")}${swapped[3] ?? ""}`);
  }
  return [...out];
}

/** Whether a listed (or aliased) id names this session family, including an effort suffix. */
function namesFamily(alias: string, family: string): boolean {
  return alias === family || alias.startsWith(`${family}-`);
}

/**
 * Cursor's models as CodeDen lists them: the CLI's default first ("Default" follows whatever
 * the user picked in Cursor), then each model the account can use. Effort levels are separate
 * model ids in Cursor's list, so no model offers efforts of its own. Session ids with a
 * `[...]` suffix are listed under the family `--list-models` uses, so a saved choice still shows.
 */
export function cursorModelInfos(models: readonly AcpModel[]): ModelInfo[] {
  const seen = new Set<string>();
  const out: ModelInfo[] = fallbackCursorModels();
  for (const m of models) {
    if (!m.id) continue;
    const id = listedModelId(m.id);
    if (id === DEFAULT_MODEL_ID || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: m.name || id,
      ...(m.description ? { description: m.description } : {}),
      efforts: [],
    });
  }
  return out;
}

/**
 * The id this session's agent knows a chosen model by. `auto` is Cursor's automatic choice
 * (`default[]`); a listed id matches the session id that carries its `[...]` parameters,
 * including CLI aliases (`claude-4.6-sonnet-high`, `cursor-grok-4.6-high`). Undefined when
 * the session doesn't offer the model: the session then runs its default. An agent that
 * reports no models gets the chosen id as it is.
 */
export function offeredModel(
  offered: readonly AcpModel[],
  model: string,
  _effort?: string | null,
): string | undefined {
  const ids = offered.map((m) => m.id).filter(Boolean);
  if (ids.length === 0 || ids.includes(model)) return model;
  if (model === "auto" || model === DEFAULT_MODEL_ID) {
    return ids.find((id) => listedModelId(id) === "auto");
  }
  const aliases = aliasesOf(model);
  let best: AcpModel | undefined;
  for (const m of offered) {
    const family = familyOf(m.id);
    if (!family || family === "default") continue;
    const listed = listedModelId(m.id);
    if (aliases.some((alias) => namesFamily(alias, family) || namesFamily(alias, listed))) {
      if (!best || family.length > familyOf(best.id).length) best = m;
    }
  }
  return best?.id;
}

/**
 * The model list the CLI prints (`agent --list-models`): one model per line as
 * `<id> - <name>`, the selected one marked `(current)` or `(default)`. Headings and blank
 * lines are skipped.
 */
export function parseModelList(text: string): { models: AcpModel[]; current?: string } {
  const models: AcpModel[] = [];
  let current: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes.
    const line = raw.replace(/\x1b\[[0-9;]*m/g, "").trim();
    const m = /^(?:[-*•]\s*)?([A-Za-z0-9][\w.:/-]*)\s+[-–—]\s+(.+?)\s*$/.exec(line);
    if (!m?.[1] || !m[2]) continue;
    const marked = /\s*\((current|default|selected)\)\s*$/i;
    if (marked.test(m[2])) current = m[1];
    models.push({ id: m[1], name: m[2].replace(marked, "").trim() });
  }
  return { models, ...(current ? { current } : {}) };
}
