import type {
  ImageRecord,
  ModelImageQuality,
  ModelInfo,
  ModelReasoningLevel,
  ToolDefinition,
  ToolParameter,
} from "../types";
import type {
  IBloomHostBookImage,
  IBloomHostFiles,
  IBloomHostInitPayload,
} from "../services/host/BloomHostBridge";
import { createAnalyticsSessionStamp } from "../services/host/BloomHostBridge";
import {
  createBloomHostPersistence,
  saveNewHistoryRecord,
} from "../services/persistence/bloomHostPersistence";
import { TOOLS } from "../components/tools/tools-registry";
import { createToolParamDefaults } from "../components/tools/toolParams";
import {
  type AnalyticsProperties,
  BATCH_RUN_EVENT,
  buildBatchRunEventProperties,
  GENERATE_EVENT,
} from "./analyticsEvents";
import { ART_STYLES, getArtStylesByCategories } from "./artStyles";
import { runBatchPool } from "./batchPool";
import { formatCost } from "./formatters";
import { normalizeGenerationTiming } from "./generationTiming";
import { getImageDimensions, type ImageDimensions } from "./imageUtils";
import {
  isLocalDummyModelOffered,
  LOCAL_DUMMY_MODEL,
  setHostDeveloperToolsEnabled,
} from "./localModels";
import {
  getModelInfoById,
  getToolModelOptions,
  normalizeModelByTool,
  resolveToolModelId,
} from "./modelsCatalog";
import { isOverLimit, SpendingBudget } from "./spendingBudget";
import { fetchOpenRouterKeyStatus } from "./openRouterKeyStatus";
import { normalizeQualityByTool, normalizeReasoningByTool } from "./persistedToolSettings";
import { getReferenceConstraints, toolRunCallsOpenRouter, toolSupportsBatch } from "./toolHelpers";
import { estimateToolRunCostUsd } from "./toolRunCostEstimate";
import {
  buildBookOriginalRecord,
  buildHostBookImageRecord,
  buildToolRunRecord,
  findBookOriginalRecord,
} from "./toolRunRecords";
import { getGenerationPoolPolicy, runToolOnImageReporting } from "./trackedToolRun";

/**
 * The editor's tools for a host that shows no window: Bloom offers them to a person's
 * own AI. components/HeadlessHost.tsx is how the host reaches this module.
 *
 * A run here is the batch run of the window (handleApplyBatchTool in
 * ImageToolsWorkspace.tsx), with the same pool, the same runToolOnImage, the same
 * history records and the same analytics events. It uses the model, reasoning and
 * quality that the person last chose for the tool in this book. The host decides
 * whether the results go into the book.
 */

/** What the host asks for. `init` is what it would send to the editor's window. */
export interface HeadlessRequest {
  init: IBloomHostInitPayload;
  /**
   * "tools": what can be run. "estimate": what a run would cost, spending nothing.
   * "run": make the pictures and add them to the book's history.
   */
  action: "tools" | "estimate" | "run";
  /** For "estimate" and "run". */
  toolId?: string;
  /** The tool's parameters that differ from its defaults. */
  params?: Record<string, string>;
  /** One of the tool's models, in place of the person's own choice for it. */
  modelId?: string;
  /** The ids of the init payload's bookImages to work on. */
  imageIds?: string[];
  /**
   * The most a run may cost, in US dollars. A run that costs money needs it. A run whose
   * estimate is higher does not start, and one that turns out to cost more than
   * estimated stops before the picture that would go past it.
   */
  maxCostUsd?: number;
  /**
   * For developers trying this out. Everything is as it would be, prices and limits included,
   * but the pictures come from the Local Dummy model: nothing is sent to OpenRouter, and no
   * key is needed. Refused where that model is not offered.
   */
  useFreeTestModel?: boolean;
}

export interface HeadlessParameterInfo {
  name: string;
  label: string;
  required: boolean;
  defaultValue?: string;
  options?: { value: string; description?: string }[];
  /** For a parameter whose value is an art style: the ids that it takes. */
  artStyleIds?: string[];
}

export interface HeadlessToolInfo {
  id: string;
  title: string;
  description: string;
  parameters: HeadlessParameterInfo[];
  /** False for a tool that does its work on this computer. */
  costsMoney: boolean;
  /** The models it can run on, the one that it would use first. */
  models: { id: string; name: string }[];
}

export interface HeadlessToolsReply {
  tools: HeadlessToolInfo[];
  /** The art styles that the tools' parameters take. */
  artStyles: { id: string; name: string; description: string; categories: string[] }[];
}

export interface HeadlessEstimateReply {
  model: { id: string; name: string };
  costsMoney: boolean;
  /** The whole job; null when it costs money and the editor has no price for the model. */
  totalUsd: number | null;
  pictures: { id: string; usd: number | null }[];
  /** Why a run of this request would be refused, or null. */
  refusal: HeadlessRefusal | null;
  /** What the person can still spend there; null when not connected or not known. */
  creditLeftUsd: number | null;
}

export interface HeadlessRunResult {
  /** The bookImages id that the picture was made from. */
  imageId: string;
  /** The picture's id in the book's history, where its record says which slot and credits it has. */
  resultId: string;
  costUsd: number;
}

export interface HeadlessRunReply {
  model: { id: string; name: string };
  /** With the expected price for any answer that did not say what it cost. */
  spentUsd: number;
  results: HeadlessRunResult[];
  failures: { imageId: string; error: string }[];
  /** For the host to record as it records the events of the editor's window. */
  analyticsEvents: { event: string; properties: AnalyticsProperties }[];
}

export type HeadlessReply = HeadlessToolsReply | HeadlessEstimateReply | HeadlessRunReply;

/** Why a run must not start. The host can go by the reason to explain it in its own words. */
export interface HeadlessRefusal {
  reason: "playground" | "not-connected" | "no-limit" | "no-price" | "over-limit";
  message: string;
}

/** What a run that must not start throws. */
export class HeadlessRefusalError extends Error {
  readonly reason: HeadlessRefusal["reason"];
  constructor(refusal: HeadlessRefusal) {
    super(refusal.message);
    this.name = "HeadlessRefusalError";
    this.reason = refusal.reason;
  }
}

/**
 * Whether a tool can run here: it makes one picture from one picture, and needs no
 * reference image, which there is no way to give yet.
 */
export const canRunHeadless = (tool: ToolDefinition): boolean =>
  toolSupportsBatch(tool) && getReferenceConstraints(tool.referenceImages).min === 0;

/** The art styles that a parameter accepts. */
const artStylesFor = (parameter: ToolParameter) =>
  getArtStylesByCategories(parameter.artStyleCategories, {
    excludeNone: parameter.excludeNoneStyle,
    excludeIds: parameter.excludeArtStyleIds,
  });

/** Whether a run must be told this parameter, because no default can stand in for it. */
const isRequired = (parameter: ToolParameter) =>
  // The default art style is only what the window's picker shows first.
  !parameter.optional && (parameter.type === "art-style" || !parameter.defaultValue);

const listTools = async (
  request: HeadlessRequest,
  files: IBloomHostFiles,
): Promise<HeadlessToolsReply> => {
  const modelByTool = normalizeModelByTool((await loadBookState(request, files))?.modelByTool);
  const tools = TOOLS.filter(canRunHeadless);
  const describeParameter = (parameter: ToolParameter): HeadlessParameterInfo => ({
    name: parameter.name,
    label: parameter.label,
    required: isRequired(parameter),
    defaultValue: isRequired(parameter) ? undefined : parameter.defaultValue,
    artStyleIds:
      parameter.type === "art-style" ? artStylesFor(parameter).map((style) => style.id) : undefined,
    options: parameter.options?.map((value) => ({
      value,
      description: parameter.optionDetails?.[value]?.description,
    })),
  });
  const described = tools.map((tool) => {
    const usualModelId = resolveToolModelId(tool, modelByTool, null);
    return {
      id: tool.id,
      title: tool.title,
      description: tool.description,
      costsMoney: toolRunCallsOpenRouter(tool, usualModelId),
      models: getToolModelOptions(tool, null)
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => Number(b.id === usualModelId) - Number(a.id === usualModelId)),
      parameters: tool.parameters
        // Inside a host the size is the slot's, and the window shows no control for it.
        .filter((parameter) => parameter.type !== "target-resolution")
        .map(describeParameter),
    };
  });
  const usableStyleIds = new Set(
    described.flatMap((tool) => tool.parameters.flatMap((p) => p.artStyleIds ?? [])),
  );
  return {
    tools: described,
    artStyles: ART_STYLES.filter((style) => usableStyleIds.has(style.id)).map(
      ({ id, name, description, categories }) => ({
        id,
        name,
        description: description ?? "",
        categories: categories ?? [],
      }),
    ),
  };
};

/** The tool's parameters for a run. Throws, saying what is wrong, when they cannot be used. */
export const resolveHeadlessParams = (
  tool: ToolDefinition,
  given: Record<string, string>,
): Record<string, string> => {
  const known = tool.parameters.map((parameter) => parameter.name);
  const unknown = Object.keys(given).filter((name) => !known.includes(name));
  if (unknown.length) {
    throw new Error(
      `${tool.title} has no parameter "${unknown[0]}". It has: ${known.join(", ") || "none"}.`,
    );
  }
  tool.parameters.forEach((parameter) => {
    const value = given[parameter.name];
    if (!value?.trim()) {
      if (isRequired(parameter))
        throw new Error(`${tool.title} needs the parameter "${parameter.name}".`);
      return;
    }
    const allowed =
      parameter.type === "art-style"
        ? artStylesFor(parameter).map((style) => style.id)
        : parameter.options;
    if (allowed && !allowed.includes(value)) {
      throw new Error(
        `"${value}" is not a value of "${parameter.name}". It can be: ${allowed.join(", ")}.`,
      );
    }
  });
  return { ...createToolParamDefaults()[tool.id], ...given };
};

/** What the book's `.ai-image-editor/` folder holds: the history, and the person's choices. */
const loadBookState = (request: HeadlessRequest, files: IBloomHostFiles) =>
  createBloomHostPersistence(files, { historyImages: request.init.history ?? [] }).load();

/** Everything that "estimate" and "run" work out from the request. */
interface PreparedRun {
  tool: ToolDefinition;
  toolModel: ModelInfo;
  params: Record<string, string>;
  /** The pictures to edit. */
  images: {
    source: IBloomHostBookImage;
    record: ImageRecord & { resolution: ImageDimensions };
    /** What it is expected to cost; null when it costs money and has no price. */
    usd: number | null;
  }[];
  costsMoney: boolean;
  totalUsd: number | null;
  history: ImageRecord[];
  reasoningByTool: Record<string, ModelReasoningLevel>;
  qualityByTool: Record<string, ModelImageQuality>;
}

const prepareRun = async (
  request: HeadlessRequest,
  files: IBloomHostFiles,
): Promise<PreparedRun> => {
  const tool = TOOLS.find((candidate) => candidate.id === request.toolId);
  if (!tool || !canRunHeadless(tool)) {
    const ids = TOOLS.filter(canRunHeadless).map((candidate) => candidate.id);
    throw new Error(
      `"${request.toolId ?? ""}" is not a tool that can run without the window. These can: ${ids.join(", ")}.`,
    );
  }
  const params = resolveHeadlessParams(tool, request.params ?? {});

  const saved = await loadBookState(request, files);
  const options = getToolModelOptions(tool, null);
  if (request.modelId && !options.some((model) => model.id === request.modelId)) {
    throw new Error(
      `${tool.title} cannot run on "${request.modelId}". It can run on: ${options.map((model) => model.id).join(", ")}.`,
    );
  }
  const modelId =
    request.modelId ?? resolveToolModelId(tool, normalizeModelByTool(saved?.modelByTool), null);
  const toolModel = getModelInfoById(modelId);
  if (!toolModel) throw new Error(`The model catalog has no model "${modelId}".`);
  const costsMoney = toolRunCallsOpenRouter(tool, modelId);

  // Each picture once, however often it is named.
  const imageIds = [...new Set(request.imageIds)];
  if (!imageIds.length) throw new Error("No picture was chosen.");
  if (request.useFreeTestModel && !isLocalDummyModelOffered()) {
    throw new Error("The free test model is not offered here.");
  }
  const images = await Promise.all(
    imageIds.map(async (id, index) => {
      const source = request.init.bookImages.find((image) => image.id === id);
      if (!source || source.isPlaceholder) throw new Error(`The book has no picture "${id}".`);
      const resolution = await getImageDimensions(source.src);
      if (!resolution.width || !resolution.height) {
        throw new Error(`The picture "${source.pageLabel ?? id}" could not be read.`);
      }
      const record = { ...buildHostBookImageRecord(source, index), resolution };
      const estimate = estimateToolRunCostUsd({
        tool,
        toolModel,
        params,
        target: { resolution, suggestedTarget: source.suggestedTarget ?? null },
        referenceResolutions: [],
      });
      return { source, record, usd: estimate?.usd ?? (costsMoney ? null : 0) };
    }),
  );
  return {
    tool,
    toolModel,
    params,
    images,
    costsMoney,
    totalUsd: images.some((image) => image.usd === null)
      ? null
      : images.reduce((sum, image) => sum + (image.usd ?? 0), 0),
    history: saved?.appState.history ?? [],
    reasoningByTool: normalizeReasoningByTool(saved?.reasoningByTool),
    qualityByTool: normalizeQualityByTool(saved?.qualityByTool),
  };
};

/** Why a run must not start, or null when it may. */
const findRefusal = (run: PreparedRun, request: HeadlessRequest): HeadlessRefusal | null => {
  if (request.init.playgroundMode) {
    return {
      reason: "playground",
      message:
        'This book is made from the "Playground" template, where the AI Image Editor makes no pictures.',
    };
  }
  if (!run.costsMoney) return null;
  if (!request.init.apiKey?.trim() && !request.useFreeTestModel) {
    return {
      reason: "not-connected",
      message: "The AI Image Editor is not connected to OpenRouter.",
    };
  }
  // The request comes as JSON from a script, so the type is only a promise.
  if (!Number.isFinite(request.maxCostUsd) || request.maxCostUsd! < 0) {
    return {
      reason: "no-limit",
      message: "Say the most that a run may cost, as a number of US dollars.",
    };
  }
  if (run.totalUsd === null) {
    return {
      reason: "no-price",
      message: `There is no price for ${run.toolModel.name}, so its cost cannot be limited.`,
    };
  }
  if (isOverLimit(run.totalUsd, request.maxCostUsd!)) {
    return {
      reason: "over-limit",
      message: `This would cost about ${formatCost(run.totalUsd)}, which is more than the limit of ${formatCost(request.maxCostUsd!)}.`,
    };
  }
  return null;
};

const estimate = async (
  request: HeadlessRequest,
  files: IBloomHostFiles,
): Promise<HeadlessEstimateReply> => {
  const run = await prepareRun(request, files);
  const apiKey = request.init.apiKey?.trim();
  // Best effort, as in the window: an estimate is still worth having without it.
  const status =
    run.costsMoney && apiKey && !request.useFreeTestModel
      ? await fetchOpenRouterKeyStatus(apiKey).catch(() => null)
      : null;
  const amounts = [status?.limitRemaining, status?.accountRemainingCredits].filter(
    (amount): amount is number => typeof amount === "number",
  );
  return {
    model: { id: run.toolModel.id, name: run.toolModel.name },
    costsMoney: run.costsMoney,
    totalUsd: run.totalUsd,
    pictures: run.images.map(({ source, usd }) => ({ id: source.id, usd })),
    refusal: findRefusal(run, request),
    creditLeftUsd: amounts.length ? Math.min(...amounts) : null,
  };
};

const run = async (
  request: HeadlessRequest,
  files: IBloomHostFiles,
  onProgress: (done: number, total: number) => void,
): Promise<HeadlessRunReply> => {
  const prepared = await prepareRun(request, files);
  const refusal = findRefusal(prepared, request);
  if (refusal) throw new HeadlessRefusalError(refusal);
  const { tool, params, images } = prepared;
  const toolModel = request.useFreeTestModel ? LOCAL_DUMMY_MODEL : prepared.toolModel;

  const stamp = createAnalyticsSessionStamp();
  const analyticsEvents: HeadlessRunReply["analyticsEvents"] = [];
  const track = (event: string, properties: AnalyticsProperties) =>
    analyticsEvents.push({ event, properties: { ...stamp(properties), withoutWindow: true } });
  const trackBatch = (phase: "started" | "finished", succeeded: number, failed: number) => {
    if (images.length < 2) return;
    track(
      BATCH_RUN_EVENT,
      buildBatchRunEventProperties({
        tool,
        toolModel,
        params,
        imageCount: images.length,
        phase,
        succeeded,
        failed,
        cancelled: 0,
      }),
    );
  };

  const results: HeadlessRunResult[] = [];
  const failures: HeadlessRunReply["failures"] = [];
  const attempts = { count: 0 };
  const signal = new AbortController().signal;
  // A job that is free of charge has nothing to keep to.
  const budget = new SpendingBudget(prepared.costsMoney ? request.maxCostUsd! : Infinity);

  const runOne = async (id: string) => {
    const { source, record, usd } = images.find((image) => image.source.id === id)!;
    let requestIsUnderWay = false;
    // Also before the first request, so that a picture that does not fit costs no work, and
    // so that the free test model keeps to the limit, too.
    budget.reserve(id, usd ?? 0);
    let runResult;
    try {
      runResult = await runToolOnImageReporting(
        {
          tool,
          toolModel,
          requiresEditImage: true,
          targetImage: record,
          targetSlotPageLabel: source.pageLabel ?? null,
          hostSuggestedTarget: record.suggestedTarget ?? null,
          params,
          constrainedReferences: [],
          reasoningByTool: prepared.reasoningByTool,
          qualityByTool: prepared.qualityByTool,
          generationTiming: normalizeGenerationTiming(undefined),
          resolvedApiKey: request.useFreeTestModel ? undefined : (request.init.apiKey ?? undefined),
          useEnvDefaultModelId: false,
          signal,
          onProgressStart: () => {},
          onPhase: () => {},
          beforeOpenRouterRequest: () => {
            budget.reserve(id, usd ?? 0);
            requestIsUnderWay = true;
          },
          // Not the cost in the run's result: OpenRouter also charges for an answer without a
          // picture, after which the run tries again or fails.
          onOpenRouterResponse: ({ usage, status }) => {
            const costIfUnsaid = status >= 200 && status < 300 ? null : 0;
            budget.settle(id, typeof usage?.cost === "number" ? usage.cost : costIfUnsaid);
            requestIsUnderWay = false;
          },
        },
        {
          batch: images.length > 1,
          batchSize: images.length,
          slotId: id,
          launchedBookImageId: null,
          bookImageSlotIds: request.init.bookImages.map((image) => image.id),
          targetSlotEmpty: false,
        },
        attempts,
        (properties) => track(GENERATE_EVENT, properties),
      );
    } finally {
      // A request that was sent and never answered may have been charged for.
      if (requestIsUnderWay) budget.settle(id, null);
      else budget.release(id);
    }

    let original = findBookOriginalRecord(prepared.history, record);
    if (!original) {
      original = await buildBookOriginalRecord(record);
      await saveNewHistoryRecord(files, original);
    }
    const result: ImageRecord = {
      ...(await buildToolRunRecord({
        tool,
        params,
        imageData: runResult.processedImageData,
        runResult,
        targetImage: record,
        references: [],
        parentId: original.id,
        incomingSlotId: id,
      })),
      sourceFingerprint: source.fingerprint,
    };
    // Saved at once, so that a failure later in the run cannot lose a picture that is paid for.
    await saveNewHistoryRecord(files, result);
    results.push({ imageId: id, resultId: result.id, costUsd: runResult.cost });
  };

  trackBatch("started", 0, 0);
  const reportProgress = () => onProgress(results.length + failures.length, images.length);
  reportProgress();
  await runBatchPool(
    images.map((image) => image.source.id),
    runOne,
    {
      ...getGenerationPoolPolicy(toolModel.id),
      signal,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    {
      onSuccess: reportProgress,
      onFailure: (imageId, error) => {
        failures.push({ imageId, error: error instanceof Error ? error.message : String(error) });
        reportProgress();
      },
    },
  );
  trackBatch("finished", results.length, failures.length);
  const bookOrder = images.map((image) => image.source.id);
  results.sort((a, b) => bookOrder.indexOf(a.imageId) - bookOrder.indexOf(b.imageId));
  return {
    model: { id: toolModel.id, name: toolModel.name },
    spentUsd: budget.spentUsd,
    results,
    failures,
    analyticsEvents,
  };
};

/** Do what the host asks. Throws, saying why in words for the person's AI, when it cannot. */
export const handleHeadlessRequest = async (
  request: HeadlessRequest,
  files: IBloomHostFiles,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<HeadlessReply> => {
  setHostDeveloperToolsEnabled(Boolean(request.init.showDeveloperTools));
  switch (request.action) {
    case "tools":
      return listTools(request, files);
    case "estimate":
      return estimate(request, files);
    case "run":
      return run(request, files, onProgress);
  }
};
