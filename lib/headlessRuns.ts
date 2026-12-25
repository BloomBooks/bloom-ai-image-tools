import type {
  ImageCredits,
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
import { OpenRouterApiError } from "../services/openRouterService";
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
import { ART_STYLES, CLEAR_ART_STYLE_ID } from "./artStyles";
import {
  BATCH_CONCURRENCY,
  BATCH_RATE_LIMIT_MAX_RETRIES,
  resolveBatchRetryDelaysMs,
  runBatchPool,
} from "./batchPool";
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
import { isAbortError, runToolOnImageReporting } from "./trackedToolRun";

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
   * For "run": the most it may cost, in US dollars. A run that costs money needs it. A
   * run whose estimate is higher does not start, and one that turns out to cost more
   * than estimated stops before the picture that would go past it.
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
  /** True when the value is the id of an art style. */
  isArtStyle?: boolean;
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
  artStyles: { id: string; name: string; description: string; categories: string[] }[];
}

export interface HeadlessEstimateReply {
  model: { id: string; name: string };
  costsMoney: boolean;
  /** The whole job; null when it costs money and the editor has no price for the model. */
  totalUsd: number | null;
  pictures: { id: string; usd: number | null }[];
  /** Whether the person has connected the editor to OpenRouter. */
  isConnected: boolean;
  /** What the person can still spend there; null when not connected or not known. */
  creditLeftUsd: number | null;
}

export interface HeadlessRunResult {
  /** The bookImages id that the picture was made from. */
  imageId: string;
  /** The picture's id in the book's history, for the host's commit. */
  resultId: string;
  credits: ImageCredits | null;
  costUsd: number;
  size: ImageDimensions;
  sourceSize: ImageDimensions;
}

export interface HeadlessRunReply {
  model: { id: string; name: string };
  spentUsd: number;
  results: HeadlessRunResult[];
  failures: { imageId: string; error: string }[];
  /** For the host to record as it records the events of the editor's window. */
  analyticsEvents: { event: string; properties: AnalyticsProperties }[];
}

export type HeadlessReply = HeadlessToolsReply | HeadlessEstimateReply | HeadlessRunReply;

/** A refusal that the host may want to explain in its own words. */
export class HeadlessRefusal extends Error {
  readonly reason: "not-connected" | "over-limit";
  constructor(reason: HeadlessRefusal["reason"], message: string) {
    super(message);
    this.name = "HeadlessRefusal";
    this.reason = reason;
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
  ART_STYLES.filter(
    (style) =>
      !(parameter.excludeNoneStyle && style.id === CLEAR_ART_STYLE_ID) &&
      !parameter.excludeArtStyleIds?.includes(style.id),
  );

/** Whether a run must be told this parameter, because no default can stand in for it. */
const isRequired = (parameter: ToolParameter) =>
  // The default art style is only what the window's picker shows first.
  !parameter.optional && (parameter.type === "art-style" || !parameter.defaultValue);

const listTools = (): HeadlessToolsReply => ({
  tools: TOOLS.filter(canRunHeadless).map((tool) => {
    const defaultModelId = resolveToolModelId(tool);
    return {
      id: tool.id,
      title: tool.title,
      description: tool.description,
      costsMoney: toolRunCallsOpenRouter(tool, defaultModelId),
      models: getToolModelOptions(tool)
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => Number(b.id === defaultModelId) - Number(a.id === defaultModelId)),
      parameters: tool.parameters
        // Inside a host the size is the slot's, and the window shows no control for it.
        .filter((parameter) => parameter.type !== "target-resolution")
        .map((parameter) => ({
          name: parameter.name,
          label: parameter.label,
          required: isRequired(parameter),
          ...(isRequired(parameter) ? {} : { defaultValue: parameter.defaultValue }),
          ...(parameter.type === "art-style" ? { isArtStyle: true } : {}),
          ...(parameter.options
            ? {
                options: parameter.options.map((value) => ({
                  value,
                  description: parameter.optionDetails?.[value]?.description,
                })),
              }
            : {}),
        })),
    };
  }),
  artStyles: ART_STYLES.filter((style) => style.id !== CLEAR_ART_STYLE_ID).map(
    ({ id, name, description, categories }) => ({
      id,
      name,
      description: description ?? "",
      categories: categories ?? [],
    }),
  ),
});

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

  const saved = await createBloomHostPersistence(files, {
    historyImages: request.init.history ?? [],
  }).load();
  const options = getToolModelOptions(tool);
  if (request.modelId && !options.some((model) => model.id === request.modelId)) {
    throw new Error(
      `${tool.title} cannot run on "${request.modelId}". It can run on: ${options.map((model) => model.id).join(", ")}.`,
    );
  }
  const modelId =
    request.modelId ?? resolveToolModelId(tool, normalizeModelByTool(saved?.modelByTool));
  const toolModel = getModelInfoById(modelId);
  if (!toolModel) throw new Error(`The model catalog has no model "${modelId}".`);
  const costsMoney = toolRunCallsOpenRouter(tool, modelId);

  if (!request.imageIds?.length) throw new Error("No picture was chosen.");
  if (request.useFreeTestModel && !isLocalDummyModelOffered()) {
    throw new Error("The free test model is not offered here.");
  }
  const images = await Promise.all(
    request.imageIds.map(async (id, index) => {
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
    isConnected: Boolean(apiKey) || Boolean(request.useFreeTestModel),
    creditLeftUsd: amounts.length ? Math.min(...amounts) : null,
  };
};

const formatUsd = (usd: number) => `$${usd.toFixed(2)}`;

/** Refuse a run that must not start. */
const checkMayRun = (run: PreparedRun, request: HeadlessRequest) => {
  if (request.init.playgroundMode) {
    throw new Error(
      'This book is made from the "Playground" template, where the AI Image Editor makes no pictures.',
    );
  }
  if (!run.costsMoney) return;
  if (!request.init.apiKey?.trim() && !request.useFreeTestModel) {
    throw new HeadlessRefusal(
      "not-connected",
      "The AI Image Editor is not connected to OpenRouter.",
    );
  }
  if (request.maxCostUsd === undefined) {
    throw new Error("A run that costs money must say the most that it may cost.");
  }
  if (run.totalUsd === null) {
    throw new Error(`There is no price for ${run.toolModel.name}, so its cost cannot be limited.`);
  }
  if (run.totalUsd > request.maxCostUsd) {
    throw new HeadlessRefusal(
      "over-limit",
      `This would cost about ${formatUsd(run.totalUsd)}, which is more than the limit of ${formatUsd(request.maxCostUsd)}. Nothing was run.`,
    );
  }
};

const run = async (
  request: HeadlessRequest,
  files: IBloomHostFiles,
  onProgress: (done: number, total: number) => void,
): Promise<HeadlessRunReply> => {
  const prepared = await prepareRun(request, files);
  checkMayRun(prepared, request);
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
  const maxCostUsd = request.maxCostUsd ?? 0;
  let spentUsd = 0;
  // What the runs that have not finished yet are expected to cost.
  let committedUsd = 0;

  const runOne = async (id: string) => {
    const { record, usd } = images.find((image) => image.source.id === id)!;
    const expectedUsd = usd ?? 0;
    // A small allowance, so that adding fractions of a cent cannot refuse the last picture.
    if (prepared.costsMoney && spentUsd + committedUsd + expectedUsd > maxCostUsd + 1e-6) {
      throw new Error(
        `Not made: ${formatUsd(spentUsd)} is spent, and this picture would go past the limit of ${formatUsd(maxCostUsd)}.`,
      );
    }
    committedUsd += expectedUsd;
    let runResult;
    try {
      runResult = await runToolOnImageReporting(
        {
          tool,
          toolModel,
          requiresEditImage: true,
          targetImage: record,
          targetSlotPageLabel:
            request.init.bookImages.find((image) => image.id === id)?.pageLabel ?? null,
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
      committedUsd -= expectedUsd;
    }
    spentUsd += runResult.cost;

    let original = findBookOriginalRecord(prepared.history, record);
    if (!original) {
      original = await buildBookOriginalRecord(record);
      await saveNewHistoryRecord(files, original);
    }
    const result = await buildToolRunRecord({
      tool,
      params,
      imageData: runResult.processedImageData,
      runResult,
      targetImage: record,
      references: [],
      parentId: original.id,
      incomingSlotId: id,
    });
    // Saved at once, so that a failure later in the run cannot lose a picture that is paid for.
    await saveNewHistoryRecord(files, result);
    results.push({
      imageId: id,
      resultId: result.id,
      credits: result.credits ?? null,
      costUsd: runResult.cost,
      size: result.resolution ?? record.resolution,
      sourceSize: record.resolution,
    });
  };

  trackBatch("started", 0, 0);
  const reportProgress = () => onProgress(results.length + failures.length, images.length);
  reportProgress();
  await runBatchPool(
    images.map((image) => image.source.id),
    runOne,
    {
      concurrency: BATCH_CONCURRENCY,
      retryDelaysMs: resolveBatchRetryDelaysMs(),
      maxRetries: BATCH_RATE_LIMIT_MAX_RETRIES,
      signal,
      isRateLimited: (error) =>
        error instanceof OpenRouterApiError && error.reason === "rate-limited",
      isAbortError,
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
    spentUsd,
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
      return listTools();
    case "estimate":
      return estimate(request, files);
    case "run":
      return run(request, files, onProgress);
  }
};
