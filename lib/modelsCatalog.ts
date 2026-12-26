import JSON5 from "json5";
import modelCatalogText from "../data/models-registry.json5";
import type {
  MeasuredStats,
  ModelImageQuality,
  ModelInfo,
  ModelReasoningLevel,
  ToolDefinition,
} from "../types";
import { isLocalDummyModelOffered, LOCAL_DUMMY_MODEL_ID, withLocalModels } from "./localModels";
import {
  clampImageSizeTier,
  DEFAULT_SIZE_TOKEN,
  formatPixelSize,
  type ImageSizeTier,
  IMAGE_SIZE_TIERS,
  OPENAI_IMAGE_SIZE_CONSTRAINTS,
  parseAspectRatio,
  type PixelSize,
  pixelsForTier,
  sizeTokenToImageSizeTier,
  snapToOpenAiImageSize,
} from "./imageSizes";
import type { TokenPricing } from "./imageCostEstimate";
import {
  getPlanModel,
  getSubscriptionModel,
  SUBSCRIPTION_MODELS,
  type SubscriptionModelInfo,
} from "./subscriptionModels";
import type { SubscriptionProviderId } from "./subscriptionHost";

export const MODEL_CATALOG: ModelInfo[] = (() => {
  try {
    const parsed = JSON5.parse(modelCatalogText);
    return Array.isArray(parsed) ? withLocalModels(parsed as ModelInfo[]) : [];
  } catch (err) {
    console.error("Failed to parse model registry (JSON5)", err);
    return [];
  }
})();

export const DEFAULT_MODEL: ModelInfo | null =
  MODEL_CATALOG.find((model) => model.default) || MODEL_CATALOG[0] || null;

export const getModelInfoById = (modelId: string | null | undefined) => {
  const id = (modelId || "").trim();
  if (!id) return null;
  return MODEL_CATALOG.find((model) => model.id === id) || getSubscriptionModel(id);
};

export const getModelNameById = (modelId: string | null | undefined) => {
  return getModelInfoById(modelId)?.name || null;
};

/**
 * Resolves the ordered list of OpenRouter model keys to send for a request.
 * Returns `[id, fallbackId]` when the catalog entry declares a fallback, so
 * OpenRouter can route to the successor key once a `...-preview` key is retired.
 * Falls back to just the requested id for unknown models (e.g. env overrides).
 */
export const getRequestModelIds = (modelId: string | null | undefined): string[] => {
  const id = (modelId || "").trim();
  if (!id) return [];
  const fallbackId = getModelInfoById(id)?.fallbackId?.trim();
  return fallbackId && fallbackId !== id ? [id, fallbackId] : [id];
};

/**
 * Which OpenRouter endpoint serves a model. Defaults to chat/completions,
 * which is what every chat-style image model uses; a dedicated image model
 * declares "images" in the catalog and 400s on chat/completions. An unknown id
 * (an env override, or a key the registry has not caught up with) gets the
 * default.
 */
export const getOpenRouterEndpointForModel = (
  modelId: string | null | undefined,
): "chat/completions" | "images" =>
  getModelInfoById(modelId)?.openRouterEndpoint ?? "chat/completions";

/**
 * The reasoning levels a model accepts, in the order the picker should offer
 * them. Empty means the model takes no reasoning parameter, and the picker
 * shows no reasoning control.
 *
 * Each catalog entry lists its own levels, because they differ per model rather
 * than per family: one Gemini key may make thinking mandatory and answer
 * `effort: "none"` with a 400, while another has two thinking levels and
 * treats "low", "medium" and "high" as the same one. An unknown id
 * (an env override, or a key the registry has not caught up with) gets the full
 * set rather than none, so a level stays reachable.
 */
export const getReasoningLevelsForModel = (
  modelId: string | null | undefined,
): ModelReasoningLevel[] => {
  const model = getModelInfoById(modelId);
  if (!model) return [...MODEL_REASONING_LEVELS];
  return model.reasoningLevels ? [...model.reasoningLevels] : [];
};

/**
 * What to put in a request to ask a model for a particular output size, or null
 * when the model takes no size parameter and the caller should send none.
 *
 * Each family is resolved by its own rule rather than a shared one, because the
 * two take different kinds of value: a Gemini key takes a tier token capped by
 * the model's ceiling, and a GPT Image 2.5 key takes pixels snapped to its own
 * constraints. `desiredPixels` is what the caller actually wants (Bloom's
 * suggested target for a book slot, say); `aspectRatio` is the shape the user
 * picked; `requestedTier` is the coarse choice from the size picker, which
 * decides the long edge when there are no exact pixels to honour.
 *
 * A pixel-size model gets null when the caller knows neither exact pixels nor a
 * concrete shape. Falling back to a square would be worse than sending nothing:
 * on an edit, an explicit size overrides the source image's shape, so a guess
 * would crop or letterbox every edit whose tool has no shape picker.
 */
export type ImageSizeRequest =
  | { parameter: "image_config.image_size"; value: ImageSizeTier }
  | { parameter: "size"; value: string };

export const resolveImageSizeRequest = (
  modelId: string | null | undefined,
  requestedTier: ImageSizeTier,
  options?: { desiredPixels?: PixelSize | null; aspectRatio?: string | null },
): ImageSizeRequest | null => {
  const parameter = getModelInfoById(modelId)?.sizeParameter;
  if (!parameter) {
    return null;
  }
  if (parameter === "image_config.image_size") {
    return { parameter, value: resolveImageSizeTierForModel(modelId, requestedTier) };
  }
  const target =
    options?.desiredPixels ??
    (parseAspectRatio(options?.aspectRatio)
      ? pixelsForTier(requestedTier, options?.aspectRatio)
      : null);
  if (!target) {
    return null;
  }
  return { parameter, value: formatPixelSize(snapToOpenAiImageSize(target)) };
};

/**
 * The largest `image_config.image_size` tier a model accepts, or null when the
 * catalog does not say. Null means "do not clamp": an unknown id (an env
 * override, or a key the registry has not caught up with) is better sent as
 * asked than silently reduced.
 */
export const getMaxImageSizeForModel = (modelId: string | null | undefined): ImageSizeTier | null =>
  getModelInfoById(modelId)?.maxImageSize ?? null;

/**
 * The most input images a model takes in one request (edit image plus
 * references), or null when the catalog does not know and nothing should be
 * checked. See ModelInfo.maxInputImages.
 */
export const getMaxInputImagesForModel = (modelId: string | null | undefined): number | null =>
  getModelInfoById(modelId)?.maxInputImages ?? null;

/** Whether this model takes its output size as pixels ("1536x1024"). */
export const modelTakesPixelSize = (modelId: string | null | undefined): boolean =>
  getModelInfoById(modelId)?.sizeParameter === "size";

/**
 * The edge cap and widest shape a pixel-size model will make, for the Scale
 * Up planner (lib/upscale.ts); null for a tier-token model, which has neither.
 */
export const getPixelSizeLimitsForModel = (
  modelId: string | null | undefined,
): { maxEdge: number; maxEdgeRatio: number } | null =>
  modelTakesPixelSize(modelId)
    ? {
        maxEdge: OPENAI_IMAGE_SIZE_CONSTRAINTS.maxEdge,
        maxEdgeRatio: OPENAI_IMAGE_SIZE_CONSTRAINTS.maxEdgeRatio,
      }
    : null;

/**
 * The size a model would actually be sent for the pixels asked of it: snapped
 * to the model's own rules for a pixel-size model (GPT Image 2.5's 16-pixel
 * grid, 3840 edge and pixel budget), and unchanged for every other model,
 * whose tier tokens the labels already describe. This is what a label should
 * show so it does not promise pixels the request cannot carry.
 */
export const snapPixelsForModel = (
  modelId: string | null | undefined,
  desired: PixelSize | null,
): PixelSize | null => {
  if (!desired || !modelTakesPixelSize(modelId)) return desired;
  return snapToOpenAiImageSize(desired);
};

export interface SizeOption {
  token: string;
  /** The tier's name, which is what the closed picker shows. */
  label: string;
  /**
   * The pixels this token will be sent as, for a model that takes pixels
   * ("2880x2880"); absent for a model that takes the token itself.
   */
  pixels?: string;
}

/**
 * The size options to offer for a model. The tier's name is the label on every
 * model, so the picker reads the same way whichever model is selected. A
 * pixel-size model also carries the pixels each token will be sent in the given
 * shape, since on GPT Image 2.5 "4k" is 2880x2880 for a square, and two tokens
 * that land on the same pixels collapse into one, so the list never offers the
 * same request twice.
 */
export const getSizeOptionsForModel = (
  options: string[] | null | undefined,
  modelId: string | null | undefined,
  aspectRatio: string | null | undefined,
): SizeOption[] => {
  const tokens = getSizeTokenOptionsForModel(options, modelId);
  if (!modelTakesPixelSize(modelId)) {
    return tokens.map((token) => ({ token, label: token }));
  }
  const seen = new Set<string>();
  const result: SizeOption[] = [];
  for (const token of tokens) {
    const request = resolveImageSizeRequest(modelId, sizeTokenToImageSizeTier(token), {
      aspectRatio: parseAspectRatio(aspectRatio) ? aspectRatio : "1:1",
    });
    const pixels = request?.parameter === "size" ? request.value : undefined;
    if (pixels && seen.has(pixels)) continue;
    if (pixels) seen.add(pixels);
    result.push({ token, label: token, ...(pixels ? { pixels } : {}) });
  }
  return result;
};

/**
 * The `quality` values a model takes, in the order the picker should offer
 * them. Empty means the model takes no quality parameter, and the picker shows
 * no quality control. See ModelInfo.qualityLevels.
 */
export const getQualityLevelsForModel = (modelId: string | null | undefined): ModelImageQuality[] =>
  getModelInfoById(modelId)?.qualityLevels ?? [];

export const MODEL_IMAGE_QUALITIES: ModelImageQuality[] = [
  "auto",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const isModelImageQuality = (value: unknown): value is ModelImageQuality =>
  typeof value === "string" && MODEL_IMAGE_QUALITIES.includes(value as ModelImageQuality);

/**
 * The quality a run of this tool on this model sends: the user's remembered
 * choice when the model takes it, else "auto" for a model that takes quality at
 * all, else null, and the request carries no quality parameter. A choice
 * remembered under one model is not sent to another that does not list it.
 */
export const resolveToolQuality = (
  tool: ToolDefinition,
  model: ModelInfo | null,
  qualityByTool?: Record<string, ModelImageQuality>,
): ModelImageQuality | null => {
  const accepted = getQualityLevelsForModel(model?.id);
  if (accepted.length === 0) return null;
  const remembered = qualityByTool?.[tool.id];
  if (isModelImageQuality(remembered) && accepted.includes(remembered)) return remembered;
  return accepted.includes("auto") ? "auto" : accepted[0];
};

/**
 * The tier to put in a request for this model: what the caller asked for,
 * reduced to the model's ceiling. OpenRouter answers an over-large tier with a
 * 400, so this must run before the request goes out.
 */
export const resolveImageSizeTierForModel = (
  modelId: string | null | undefined,
  requested: ImageSizeTier,
): ImageSizeTier => clampImageSizeTier(requested, getMaxImageSizeForModel(modelId));

/**
 * The fixed price of one image from this model at a size token ("1k", "4k"),
 * after the model's ceiling: its price for that tier when the catalog lists
 * one, else its single per-image price. Null for a model priced by tokens or
 * not at all.
 */
export const getPricePerImageUsd = (
  model: ModelInfo | null | undefined,
  sizeToken: string | null | undefined,
): number | null => {
  if (!model) return null;
  const tier = clampImageSizeTier(sizeTokenToImageSizeTier(sizeToken), model.maxImageSize);
  const price = model.pricePerImageUsdBySize?.[tier] ?? model.pricePerImageUsd;
  return typeof price === "number" && price > 0 ? price : null;
};

/**
 * The size tokens worth offering for a model: the tool's own options minus the
 * ones above the model's ceiling. Keeps a user from picking a size that can
 * only come back as an error.
 */
export const getSizeTokenOptionsForModel = (
  options: string[] | null | undefined,
  modelId: string | null | undefined,
): string[] => {
  const allOptions = options ?? [];
  const maximum = getMaxImageSizeForModel(modelId);
  if (!maximum) return [...allOptions];
  const kept = allOptions.filter(
    (token) =>
      IMAGE_SIZE_TIERS.indexOf(sizeTokenToImageSizeTier(token)) <=
      IMAGE_SIZE_TIERS.indexOf(maximum),
  );
  // Never offer an empty list: a tool whose options all sit above the ceiling
  // still needs one choice, so keep the smallest one it declared.
  return kept.length ? kept : allOptions.slice(0, 1);
};

export const MODEL_REASONING_LEVELS: ModelReasoningLevel[] = [
  "default",
  "none",
  "low",
  "medium",
  "high",
];

export const isModelReasoningLevel = (value: unknown): value is ModelReasoningLevel =>
  typeof value === "string" && MODEL_REASONING_LEVELS.includes(value as ModelReasoningLevel);

// Shared default option list for tools that don't declare their own `modelIds`:
// every real image-capable catalog model (the localhost-only dummy is excluded),
// with the catalog default (GPT Image 2.5 Sunburst) recommended.
const DEFAULT_TOOL_MODEL_IDS = MODEL_CATALOG.filter(
  (model) => model.id !== LOCAL_DUMMY_MODEL_ID,
).map((model) => model.id);

const isFamilyWeak = (tool: ToolDefinition, model: SubscriptionModelInfo) =>
  Boolean(tool.weakModelIds?.includes(model.sameFamilyAs));

/**
 * The plan that the person makes images with, or null for OpenRouter. The tools offer that plan's
 * model and no other, or OpenRouter's models and no plan's.
 */
type PlanInUse = SubscriptionProviderId | null;

/** Whether the plan can run this tool, but does its job poorly. */
export const isPlanWeakAtTool = (tool: ToolDefinition, plan: PlanInUse): boolean =>
  plan !== null && isFamilyWeak(tool, getPlanModel(plan));

// Raw set of model ids a tool may run on (base list minus disallowed), in base
// order and limited to ids that exist in the catalog. Unordered with respect to
// recommendations — getToolModelOptions applies the default-first ordering.
const getAllowedModelIds = (tool: ToolDefinition, plan: PlanInUse): string[] => {
  const base = tool.modelIds?.length ? tool.modelIds : DEFAULT_TOOL_MODEL_IDS;
  const disallowed = new Set(tool.disallowedModelIds ?? []);
  const seen = new Set<string>();
  const ids: string[] = [];
  base.forEach((id) => {
    if (disallowed.has(id) || seen.has(id) || !getModelInfoById(id)) return;
    seen.add(id);
    ids.push(id);
  });
  // On a plan there is only that plan's model, and only for a tool that its family can do. Not
  // the dummy either: a tool left on it would then make no real images on the plan.
  if (plan) {
    const model = getPlanModel(plan);
    return ids.includes(model.sameFamilyAs) || isFamilyWeak(tool, model) ? [model.id] : [];
  }
  // The dummy model is only present in the catalog on localhost (see
  // withLocalModels). Where it exists AND developer tools are enabled
  // (standalone dev, or a host that opted in via showDeveloperTools), offer it
  // on every tool (unless the tool explicitly disallows it) as a no-network
  // engine for UI testing.
  if (
    isLocalDummyModelOffered() &&
    getModelInfoById(LOCAL_DUMMY_MODEL_ID) &&
    !disallowed.has(LOCAL_DUMMY_MODEL_ID) &&
    !seen.has(LOCAL_DUMMY_MODEL_ID)
  ) {
    ids.push(LOCAL_DUMMY_MODEL_ID);
  }
  return ids;
};

/** Recommended (ordered) model ids for a tool, limited to its allowed options. */
export const getRecommendedModelIds = (tool: ToolDefinition, plan: PlanInUse): string[] => {
  const allowed = new Set(getAllowedModelIds(tool, plan));
  if (tool.recommendedModelIds?.length) {
    return tool.recommendedModelIds.filter((id) => allowed.has(id));
  }
  // No explicit recommendation: prefer the catalog default when it's allowed.
  if (DEFAULT_MODEL && allowed.has(DEFAULT_MODEL.id)) {
    return [DEFAULT_MODEL.id];
  }
  return [];
};

/**
 * Models a tool may run on, resolved to catalog entries and ordered
 * default-first: the recommended models (in their declared order, so the
 * default comes first) followed by any remaining allowed models.
 */
export const getToolModelOptions = (tool: ToolDefinition, plan: PlanInUse): ModelInfo[] => {
  const allowedIds = getAllowedModelIds(tool, plan);
  const recommended = getRecommendedModelIds(tool, plan);
  const recommendedSet = new Set(recommended);
  const orderedIds = [...recommended, ...allowedIds.filter((id) => !recommendedSet.has(id))];
  return orderedIds
    .map((id) => getModelInfoById(id))
    .filter((model): model is ModelInfo => model !== null);
};

/** Every model with text for translators: the catalog's, and those that a plan pays for. */
export const ALL_MODELS: readonly ModelInfo[] = [...MODEL_CATALOG, ...SUBSCRIPTION_MODELS];

/** The model that replaced `modelId` (its `replaces` names it), or `modelId` itself. */
export const currentModelId = (modelId: string): string =>
  MODEL_CATALOG.find((model) => model.replaces?.includes(modelId))?.id ?? modelId;

/**
 * Each tool's saved model choice, as read back from storage: a model that a
 * newer one replaces becomes that newer one, and a choice of a model the
 * catalog no longer has, or a malformed entry, is dropped.
 */
export const normalizeModelByTool = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== "object") return {};
  const normalized: Record<string, string> = {};
  Object.entries(value as Record<string, unknown>).forEach(([toolId, modelId]) => {
    const cleanToolId = toolId.trim();
    if (!cleanToolId || typeof modelId !== "string") return;
    const current = currentModelId(modelId.trim());
    if (MODEL_CATALOG.some((model) => model.id === current)) normalized[cleanToolId] = current;
  });
  return normalized;
};

/**
 * The model a tool should run on: the user's persisted choice when it's still a
 * valid option, otherwise the first recommended model, otherwise the first
 * option, otherwise the catalog default. On a plan that has no model for the tool, "": the tool
 * cannot run, and must not fall back to a model that OpenRouter charges for.
 */
export const resolveToolModelId = (
  tool: ToolDefinition,
  modelByTool: Record<string, string>,
  plan: PlanInUse,
): string => {
  const optionIds = getToolModelOptions(tool, plan).map((model) => model.id);
  const saved = modelByTool[tool.id]?.trim();
  const persisted = saved ? currentModelId(saved) : undefined;
  if (persisted && optionIds.includes(persisted)) {
    return persisted;
  }
  const recommended = getRecommendedModelIds(tool, plan);
  if (recommended.length) {
    return recommended[0];
  }
  if (optionIds.length) {
    return optionIds[0];
  }
  return plan ? "" : (DEFAULT_MODEL?.id ?? "");
};

/**
 * Effective reasoning level for a tool run: the per-tool override, then the
 * tool's hard `imageReasoningLevel` cap, then the model's initial level, then
 * "default".
 *
 * A level the chosen model does not accept becomes "default", so a setting
 * remembered from another model cannot be sent as, say, "none" to a model that
 * does not list it; some endpoints answer that with a 400.
 */
export const resolveToolReasoningLevel = (
  tool: ToolDefinition,
  model: ModelInfo | null,
  reasoningByTool?: Record<string, ModelReasoningLevel>,
): ModelReasoningLevel => {
  const accepted = getReasoningLevelsForModel(model?.id);
  const take = (level: ModelReasoningLevel | undefined): ModelReasoningLevel | null =>
    isModelReasoningLevel(level) && accepted.includes(level) ? level : null;

  return (
    take(reasoningByTool?.[tool.id]) ??
    take(tool.imageReasoningLevel) ??
    take(model?.initialReasoningLevel) ??
    "default"
  );
};

/**
 * The per-token rates of a model priced by tokens (the GPT Image 2.5 keys), or
 * null for a model with a fixed per-image price or no price at all. See
 * ModelInfo.tokenPricing and lib/imageCostEstimate.ts.
 */
export const getTokenPricingForModel = (
  modelId: string | null | undefined,
): TokenPricing | null => {
  const pricing = getModelInfoById(modelId)?.tokenPricing;
  if (
    !pricing ||
    !Number.isFinite(pricing.textInputUsdPerMillion) ||
    !Number.isFinite(pricing.imageInputUsdPerMillion) ||
    !Number.isFinite(pricing.outputUsdPerMillion)
  ) {
    return null;
  }
  return pricing;
};

export const buildMeasuredStatKey = (
  toolId: string,
  modelId: string,
  reasoningLevel: ModelReasoningLevel,
  sizeToken: string | null | undefined,
): string =>
  `${toolId}|${modelId}|${reasoningLevel}|${(sizeToken || "").trim() || DEFAULT_SIZE_TOKEN}`;

export const getMeasuredStats = (
  toolId: string,
  modelId: string,
  reasoningLevel: ModelReasoningLevel,
  sizeToken: string | null | undefined,
  measuredStatsByKey: Record<string, MeasuredStats> | undefined,
): MeasuredStats | null => {
  const value =
    measuredStatsByKey?.[buildMeasuredStatKey(toolId, modelId, reasoningLevel, sizeToken)];
  if (!value) return null;
  const cost = typeof value.cost === "number" && !Number.isNaN(value.cost) ? value.cost : null;
  const durationMs =
    typeof value.durationMs === "number" && !Number.isNaN(value.durationMs)
      ? value.durationMs
      : null;
  if (cost == null && durationMs == null) return null;
  return { cost: cost ?? 0, durationMs: durationMs ?? 0 };
};
