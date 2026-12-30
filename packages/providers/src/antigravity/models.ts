import { type ModelInfo, ReasoningEffort } from "@codeden/contracts";
import { type AcpModel, findOption, modelsOf, optionValues } from "../acp/config";
import type { AcpSessionSetup } from "../acp/protocol";
import { LABEL_LEVEL, modelLine } from "../harden/one-pass-patterns";
import { DEFAULT_MODEL_ID } from "../util/model";

const DEFAULT_MODEL: ModelInfo = {
  id: DEFAULT_MODEL_ID,
  label: "Default",
  description: "Use Antigravity CLI's configured model",
  efforts: [],
  isDefault: true,
};

/** `gemini-4-neon-high` → its model and its level; undefined for an id without a level. */
function splitLevel(id: string): { model: string; effort: ReasoningEffort } | undefined {
  const at = id.lastIndexOf("-");
  const level = ReasoningEffort.safeParse(id.slice(at + 1));
  return at > 0 && level.success ? { model: id.slice(0, at), effort: level.data } : undefined;
}

/** One entry per model: ids that differ only in their level ("Gemini Neon (High)") are one. */
function oneByModel(listed: readonly AcpModel[]): ModelInfo[] {
  const models = new Map<string, ModelInfo>();
  for (const { id, name, description } of listed) {
    if (!id || id === DEFAULT_MODEL_ID) continue;
    const level = splitLevel(id);
    const known = models.get(level?.model ?? id);
    if (known) {
      if (level && !known.efforts.includes(level.effort)) known.efforts.push(level.effort);
      continue;
    }
    const label = name || id;
    models.set(level?.model ?? id, {
      id: level?.model ?? id,
      label: level ? label.replace(LABEL_LEVEL, "") : label,
      ...(description ? { description } : {}),
      efforts: level ? [level.effort] : [],
    });
  }
  const order = ReasoningEffort.options;
  for (const { efforts } of models.values())
    efforts.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...models.values()];
}

/**
 * The account's models as `agy models` prints them, one `<id><tab><name>` per line, without
 * opening a session. Empty when it printed none.
 */
export function parseAntigravityModels(text: string): ModelInfo[] {
  const listed = text.split(/\r?\n/).flatMap((line) => {
    const model = modelLine(line);
    return model ? [model] : [];
  });
  return listed.length > 0 ? [DEFAULT_MODEL, ...oneByModel(listed)] : [];
}

/**
 * The id a session's agent knows a chosen model by: the id itself, or the one that carries the
 * level. Undefined when it doesn't offer the model.
 */
export function offeredModel(
  offered: readonly AcpModel[],
  model: string,
  effort: string | null | undefined,
): string | undefined {
  const ids = offered.map((m) => m.id);
  if (ids.length === 0 || ids.includes(model)) return model;
  const levels = [effort, "high", "medium"].map((level) => `${model}-${level}`);
  const base = splitLevel(model)?.model;
  return (
    [...levels, base].find((id) => id !== undefined && ids.includes(id)) ??
    ids.find((id) => splitLevel(id)?.model === model)
  );
}

/**
 * agy exposes thought levels for the selected model. Keep the options already seen for
 * other models, without promising the same levels for an untried model.
 */
export function antigravityModelInfos(
  setup: AcpSessionSetup,
  previous: ModelInfo[] = [],
): ModelInfo[] {
  const reported = modelsOf(setup);
  const option = findOption(setup.configOptions, "thought_level");
  const efforts = option
    ? optionValues(option).flatMap(({ value }) => {
        const level = ReasoningEffort.safeParse(value);
        return level.success ? [level.data] : [];
      })
    : [];
  const models: ModelInfo[] = [DEFAULT_MODEL];
  for (const m of oneByModel(reported?.models ?? [])) {
    const known = previous.find((item) => item.id === m.id)?.efforts ?? [];
    const own = m.id === reported?.current ? efforts : known;
    models.push(m.efforts.length > 0 ? m : { ...m, efforts: own });
  }
  return models;
}
