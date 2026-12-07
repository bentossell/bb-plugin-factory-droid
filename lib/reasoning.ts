// Per-model reasoning levels for Factory Droid.
//
// `droid exec --output-format acp` answers session/new with every model it
// offers, and each model carries its own reasoning levels and default:
//
//   { modelId: "gemini-3.8-flash",
//     _meta: { factory: { supportedReasoningEfforts: ["low", "medium", "high"],
//                         defaultReasoningEffort: "high" } } }
//
// Droid's live `reasoning_effort` option only describes the current model, and
// its current value is the user's saved Droid level rather than the model's
// default, so bb needs this list to show the right levels for every model.
//
// Level ids are Droid's own values (`off`, `minimal`, ...), so the level a
// thread picks is exactly the value bb sends back to Droid.

export interface ReasoningEffort {
  reasoningEffort: string;
  label?: string;
  description: string;
}

export interface ModelReasoningSupport {
  reasoningDiscovery: "known";
  supportedReasoningEfforts: ReasoningEffort[];
  defaultReasoningEffort: string;
  supportedServiceTiers: { id: string }[];
}

const EFFORT_TEXT: Readonly<Record<string, { label?: string; description: string }>> = {
  off: { label: "Off", description: "No extended thinking" },
  none: { description: "No extended thinking" },
  minimal: { label: "Minimal", description: "Minimal reasoning effort" },
  low: { description: "Low reasoning effort" },
  medium: { description: "Medium reasoning effort" },
  high: { description: "High reasoning effort" },
  xhigh: { description: "Extra high reasoning effort" },
  max: { description: "Maximum reasoning effort" },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function effort(value: string): ReasoningEffort {
  const text = EFFORT_TEXT[value];
  if (text === undefined) return { reasoningEffort: value, description: value };
  return { reasoningEffort: value, ...(text.label === undefined ? {} : { label: text.label }), description: text.description };
}

// Reads one model's `_meta.factory` block; undefined when it is missing or
// not in the shape Droid sends.
function readFactoryMeta(meta: unknown): { levels: string[]; defaultLevel: string | undefined } | undefined {
  if (!isRecord(meta) || !isRecord(meta.factory)) return undefined;
  const { supportedReasoningEfforts, defaultReasoningEffort } = meta.factory;
  if (!Array.isArray(supportedReasoningEfforts)) return undefined;
  if (!supportedReasoningEfforts.every((level) => typeof level === "string" && level.length > 0)) return undefined;
  return {
    levels: [...new Set(supportedReasoningEfforts as string[])],
    defaultLevel:
      typeof defaultReasoningEffort === "string" && defaultReasoningEffort.length > 0 ? defaultReasoningEffort : undefined,
  };
}

// Reads every model's levels and default from session/new's `models` block.
// Models without Droid's metadata are left out, so bb falls back to its own
// discovery for them.
export function factoryModelSupport(models: unknown): Map<string, ModelReasoningSupport> {
  const support = new Map<string, ModelReasoningSupport>();
  if (!isRecord(models) || !Array.isArray(models.availableModels)) return support;
  for (const model of models.availableModels) {
    if (!isRecord(model) || typeof model.modelId !== "string" || model.modelId.length === 0) continue;
    const factory = readFactoryMeta(model._meta);
    if (factory === undefined) continue;
    const { levels, defaultLevel } = factory;
    support.set(model.modelId, {
      reasoningDiscovery: "known",
      supportedReasoningEfforts: levels.map(effort),
      defaultReasoningEffort:
        defaultLevel !== undefined && levels.includes(defaultLevel)
          ? defaultLevel
          : levels.includes("medium")
            ? "medium"
            : (levels[0] ?? "medium"),
      supportedServiceTiers: [],
    });
  }
  return support;
}

interface CatalogModel {
  id: string;
  reasoningDiscovery?: string;
  supportedReasoningEfforts?: unknown;
  defaultReasoningEffort?: string;
}

// bb's ACP bridge asks the dialect for declared support, then probes the
// current model's live option and lets that probe win; its default there is
// Droid's saved level. presentModel runs on the merged catalog, so it puts
// Droid's own levels and default back on every model Droid described.
export function createFactoryDroidDialect(id: string) {
  let declared = new Map<string, ModelReasoningSupport>();
  return {
    id,
    modelSupportFromSessionModels(models: unknown): Map<string, ModelReasoningSupport> {
      const support = factoryModelSupport(models);
      if (support.size > 0) declared = support;
      return support;
    },
    presentModel<T extends CatalogModel>(model: T): T {
      const support = declared.get(model.id);
      if (support === undefined) return model;
      return {
        ...model,
        reasoningDiscovery: support.reasoningDiscovery,
        supportedReasoningEfforts: support.supportedReasoningEfforts.map((entry) => ({ ...entry })),
        defaultReasoningEffort: support.defaultReasoningEffort,
      };
    },
  };
}
