import {
  GenerationTimingState,
  ImageRecord,
  ModelImageQuality,
  ModelInfo,
  ModelReasoningLevel,
  ToolDefinition,
} from "../types";
import {
  buildInputImageRoster,
  describeTooManyInputImages,
  editImage,
  generateText,
  ImageConfig,
  type EditImageOptions,
  type OpenRouterResponseRecord,
} from "../services/openRouterService";
import { BREAK_COMIC_CAPTIONS_PROMPT, BREAK_COMIC_TEXT_MODEL } from "./breakComic";
import { canUseLocalDummyModelWithoutApiKey } from "./localModels";
import { type ISubscriptionHost, SubscriptionError } from "./subscriptionHost";
import { getSubscriptionModel, type SubscriptionModelInfo } from "./subscriptionModels";
import { resolveToolQuality, resolveToolReasoningLevel } from "./modelsCatalog";
import { removeBackgroundFromImage } from "./backgroundRemoval";
import { applyPostProcessingPipeline } from "./postProcessing";
import { redrawAsPng, shrinkReferenceImage } from "./imageProcessing";
import { sniffDataUrlType } from "./imageSignature";
import {
  AUTO_ASPECT_RATIO,
  getAspectRatioPromptHint,
  resolveAspectRatioValue,
} from "./aspectRatios";
import { ensureDataUrl, getImageDimensions } from "./imageUtils";
import { estimateImageRunCostUsd } from "./imageCostEstimate";
import {
  type ImageRequestPlanInput,
  modelMakesGifForTool,
  planImageRequest,
  predictOutputPixels,
} from "./imageRequestPlan";
import { MODEL_MAKES_GIF_PARAM } from "./gifAnimationPrompt";
import {
  formatUpscaleDimensions,
  LETTERBOX_INSTRUCTION_PARAM,
  letterboxPromptInstruction,
  RESOLVED_TARGET_PIXELS_PARAM,
  type UpscaleHostTarget,
} from "./upscale";
import { cropLetterboxedResult } from "./letterboxCrop";
import { detectImageKind, RESOLVED_IMAGE_KIND_PARAM } from "./imageKind";
import { findSizeParam } from "./slotTarget";
import {
  createPromptDurationKey,
  createToolDurationKey,
  resolveEstimatedDurationMs,
} from "./generationTiming";

/** Thrown when a tool needs OpenRouter but no usable API key is available. */
export class MissingApiKeyError extends Error {
  constructor() {
    super("Connect to OpenRouter before running tools.");
    this.name = "MissingApiKeyError";
  }
}

export interface RunToolOnImageArgs {
  tool: ToolDefinition;
  toolModel: ModelInfo | null | undefined;
  requiresEditImage: boolean;
  /** The image being edited, or null for tools that don't require one (editImage: false). */
  targetImage: ImageRecord | null;
  /**
   * Page label of the book image slot this run is for ("Page 1 - Image 3"),
   * when there is one. Passed straight to editImage, where only the Local
   * Dummy model uses it (see EditImageOptions.targetSlotPageLabel).
   */
  targetSlotPageLabel?: string | null;
  /**
   * The resolution the host says the target image's container wants, which is
   * what Improve Quality scales up to (see IBloomHostBookImage.suggestedTarget).
   * Per-image, so the batch runner must pass each image's own.
   */
  hostSuggestedTarget?: UpscaleHostTarget | null;
  params: Record<string, string>;
  /** Reference images already limited to the tool's reference-count cap. */
  constrainedReferences: ImageRecord[];
  reasoningByTool: Record<string, ModelReasoningLevel>;
  /** Per-tool quality choice; only sent for a model that lists qualityLevels. */
  qualityByTool: Record<string, ModelImageQuality>;
  generationTiming: GenerationTimingState;
  /** OpenRouter key to use for network calls; unused for local-only tools (remove_background). */
  resolvedApiKey: string | undefined;
  /** Makes the image when the tool's model is one that the person's own plan pays for. */
  subscriptionHost?: ISubscriptionHost | null;
  /**
   * True in E2E, where an env-provided key means the model id should come from
   * the dev server's env rather than the UI's per-tool model selection.
   */
  useEnvDefaultModelId: boolean;
  signal: AbortSignal;
  /** Called once, right before the network/local call starts, with the progress-bar estimate. */
  onProgressStart: (estimatedDurationMs: number) => void;
  /** Called to advance the loading overlay's phase label; a no-op for single-phase tools. */
  onPhase: (index: number) => void;
  /** Told about every OpenRouter response the run receives, its caption call included. */
  onOpenRouterResponse?: (record: OpenRouterResponseRecord) => void;
  /** Called before each request for a picture; a throw stops the run (see EditImageOptions). */
  beforeOpenRouterRequest?: () => void;
}

export interface RunToolOnImageResult {
  processedImageData: string;
  /**
   * All images the generation returned (post-processed), in order. Usually
   * length 1, but interleaved image models can return several (e.g. one per
   * comic panel). processedImageData === processedImages[0].
   */
  processedImages: string[];
  durationMs: number;
  cost: number;
  model: string;
  generationText: string | null;
  reasoningLevelForRequest: ModelReasoningLevel | null;
  prompt: string;
  promptDurationKey: string;
  toolDurationKey: string;
  requestedSize: string | undefined;
  /** The target image's resolution as used for this request (for the caller's resolution cache). */
  targetImageResolution: { width: number; height: number } | undefined;
  /** performance.now()-style timestamp captured right before the call started. */
  progressStartedAt: number;
  /** True when the request spent real OpenRouter credits and the balance should be refetched. */
  shouldRefreshCredits: boolean;
}

/**
 * Runs one tool against one source image: builds the prompt, calls either
 * local background removal or the OpenRouter edit-image endpoint, and
 * post-processes the result. This is the single-image core shared by every
 * tool application; multi-phase/derived-output handling (break-comic's
 * caption call aside, which stays here since it's part of the same
 * generation phase; splitting a sheet into pieces, GIF encoding, history/strip
 * updates) stays with the caller.
 *
 * Reads nothing from workspace component state — everything comes in via
 * `args` or is returned for the caller to act on.
 */
export async function runToolOnImage(args: RunToolOnImageArgs): Promise<RunToolOnImageResult> {
  const {
    tool,
    toolModel,
    requiresEditImage,
    targetImage,
    targetSlotPageLabel,
    hostSuggestedTarget,
    params,
    constrainedReferences,
    reasoningByTool,
    qualityByTool,
    generationTiming,
    resolvedApiKey,
    subscriptionHost,
    useEnvDefaultModelId,
    signal,
    onProgressStart,
    onPhase,
    onOpenRouterResponse,
    beforeOpenRouterRequest,
  } = args;

  const targetImageResolution =
    targetImage?.resolution ??
    (targetImage?.imageData ? await getImageDimensions(targetImage.imageData) : undefined);

  // Normalize every source to a base64 data URL. Book images from the Bloom
  // host (and anything else dragged in by URL) arrive as http(s) URLs, which
  // the OpenRouter client and local background removal cannot consume.
  const targetImageData =
    requiresEditImage && targetImage ? await ensureDataUrl(targetImage.imageData) : null;
  // References are capped on the way out: they are only looked at, so the
  // pixels above MAX_REFERENCE_IMAGE_EDGE buy nothing and are charged for.
  // targetImageData above is deliberately not capped — it is the picture the
  // result is made from.
  const referenceImageData = await Promise.all(
    constrainedReferences.map(async (h) => shrinkReferenceImage(await ensureDataUrl(h.imageData))),
  );
  const sourceImages = [...(targetImageData ? [targetImageData] : []), ...referenceImageData];
  // Named images (e.g. characters named in the strip) get their name sent
  // alongside the pixels so the prompt can refer to them by name. Aligned by
  // index with sourceImages.
  const imageLabels = [
    ...(requiresEditImage && targetImage ? [targetImage.name ?? null] : []),
    ...constrainedReferences.map((h) => h.name ?? null),
  ];

  // What this run asks the model for: size token, shape, exact pixels. The
  // tool UI plans the same run from the same inputs (lib/imageRequestPlan.ts)
  // to show the size it will send and estimate its cost.
  const planInput: ImageRequestPlanInput = {
    tool,
    params,
    toolModel,
    requiresEditImage,
    targetImageResolution,
    hostTarget: hostSuggestedTarget,
    autoSizeResolution:
      tool.autoSizeFromInput && sourceImages[0] ? await getImageDimensions(sourceImages[0]) : null,
  };
  const plan = planImageRequest(planInput);
  const {
    upscaleTarget,
    settledSizeToken,
    requestedSize,
    requestedAspectRatio,
    autoSizeResolution,
  } = plan;

  // The template reads params.size for its size sentence, so it gets the tier
  // the container's size settled to rather than the word "container".
  const paramsWithSize =
    findSizeParam(tool.parameters) && settledSizeToken && settledSizeToken !== params.size
      ? { ...params, size: settledSizeToken }
      : params;
  // Each image is checked on its own, so a logo among drawings is not restored
  // as a drawing. With no pixels to read, "other", whose prompt is the safe one
  // to apply to a drawing.
  const resolvedImageKind = tool.detectsImageKind
    ? ((targetImageData ? await detectImageKind(targetImageData) : null) ?? "other")
    : null;
  const asksForGif = modelMakesGifForTool(tool, toolModel);
  const paramsWithImageKind = resolvedImageKind
    ? { ...paramsWithSize, [RESOLVED_IMAGE_KIND_PARAM]: resolvedImageKind }
    : paramsWithSize;
  const paramsForPrompt = asksForGif
    ? { ...paramsWithImageKind, [MODEL_MAKES_GIF_PARAM]: "true" }
    : paramsWithImageKind;
  // A letterboxed Scale Up asks for the canvas and says how to fill it; the
  // pixel sentence would contradict that, so it is left out.
  const letterbox = plan.scaleUp?.letterbox ?? null;
  const basePrompt = tool.promptTemplate(
    upscaleTarget && letterbox
      ? {
          ...paramsForPrompt,
          [LETTERBOX_INSTRUCTION_PARAM]: letterboxPromptInstruction(upscaleTarget, letterbox),
        }
      : upscaleTarget
        ? {
            ...paramsForPrompt,
            [RESOLVED_TARGET_PIXELS_PARAM]: formatUpscaleDimensions(upscaleTarget),
          }
        : paramsForPrompt,
  );

  const promptWithoutAspectRatio =
    tool.id === "custom"
      ? `Edit the first image. If more images are provided, treat them as style/"like this" references.\n\nInstructions:\n${basePrompt}`
      : basePrompt;

  const usesLocalBackgroundRemoval = tool.id === "remove_background";
  // An edit that keeps its image's shape gets no shape sentence: the nearest
  // listed ratio would name a shape that the picture is not.
  const keepsImageShape = plan.shapeLeftToModel && !asksForGif;
  const prompt =
    usesLocalBackgroundRemoval || keepsImageShape
      ? promptWithoutAspectRatio
      : `${promptWithoutAspectRatio}\n\n${getAspectRatioPromptHint(
          requestedAspectRatio,
          autoSizeResolution ?? targetImageResolution,
          toolModel?.supportedAspectRatios,
        )}`;
  // Undefined when the shape is left to the model, so that the request names none.
  const aspectRatioToRequest = plan.shapeLeftToModel
    ? undefined
    : resolveAspectRatioValue(
        requestedAspectRatio,
        autoSizeResolution ?? targetImageResolution,
        toolModel?.supportedAspectRatios,
      );
  const subscriptionModel = getSubscriptionModel(toolModel?.id);
  const modelTimingKey = usesLocalBackgroundRemoval
    ? "local-background-removal"
    : useEnvDefaultModelId && !subscriptionModel
      ? "default-image-model"
      : toolModel?.id || "default-image-model";
  const promptDurationKey = createPromptDurationKey(tool.id, modelTimingKey, prompt);
  const toolDurationKey = createToolDurationKey(tool.id, modelTimingKey);

  let processedImageData: string;
  let processedImages: string[] = [];
  let durationMs = 0;
  let cost = 0;
  let model = "";
  let generationText: string | null = null;
  let reasoningLevelForRequest: ModelReasoningLevel | null = null;
  const isBreakComic = tool.id === "break_comic_into_images";

  if (usesLocalBackgroundRemoval) {
    if (!targetImage || !targetImageData) {
      throw new Error("Select an image to edit before applying this tool.");
    }

    const progressStartedAt = getNowMs();
    onProgressStart(
      resolveEstimatedDurationMs(generationTiming, promptDurationKey, toolDurationKey),
    );

    const result = await removeBackgroundFromImage(targetImageData, { signal });

    processedImageData = await applyPostProcessingPipeline(
      result.imageData,
      tool.postProcessingFunctions,
    );
    processedImages = [processedImageData];
    durationMs = result.durationMs;
    model = result.model;

    return {
      processedImageData,
      processedImages,
      durationMs,
      cost,
      model,
      generationText,
      reasoningLevelForRequest,
      prompt,
      promptDurationKey,
      toolDurationKey,
      requestedSize,
      targetImageResolution,
      progressStartedAt,
      shouldRefreshCredits: false,
    };
  }

  if (subscriptionModel) {
    const progressStartedAt = getNowMs();
    onProgressStart(
      resolveEstimatedDurationMs(generationTiming, promptDurationKey, toolDurationKey),
    );
    const roster = buildInputImageRoster(sourceImages.length, imageLabels, targetImageData ? 1 : 0);
    const imageData = await makeImageWithSubscription(subscriptionHost, subscriptionModel, {
      prompt: roster ? `${roster}\n\n${prompt}` : prompt,
      images: sourceImages,
      editImageCount: targetImageData ? 1 : 0,
      aspectRatio: aspectRatioToRequest,
      signal,
    });
    processedImageData = await applyPostProcessingPipeline(imageData, tool.postProcessingFunctions);
    return {
      processedImageData,
      processedImages: [processedImageData],
      durationMs: getNowMs() - progressStartedAt,
      cost: 0,
      model: subscriptionModel.id,
      generationText: null,
      reasoningLevelForRequest: null,
      prompt,
      promptDurationKey,
      toolDurationKey,
      requestedSize,
      targetImageResolution,
      progressStartedAt,
      shouldRefreshCredits: false,
    };
  }

  const canRunWithoutApiKey = canUseLocalDummyModelWithoutApiKey(toolModel?.id);
  if (!resolvedApiKey && !canRunWithoutApiKey) {
    throw new MissingApiKeyError();
  }

  // In E2E, we authenticate via an env key. In that mode we want the model to
  // be controlled by VITE_OPENROUTER_IMAGE_MODEL (from the dev server env)
  // rather than whatever the UI's default model happens to be.
  const modelIdForRequest = canRunWithoutApiKey
    ? toolModel?.id
    : useEnvDefaultModelId
      ? undefined
      : toolModel?.id;
  // Per-tool reasoning: the user's override, then the tool's hard
  // imageReasoningLevel cap (e.g. break-comic stays at the model default so
  // it doesn't "think" away its image-output budget), then the model's
  // initial level. See resolveToolReasoningLevel.
  reasoningLevelForRequest = resolveToolReasoningLevel(tool, toolModel ?? null, reasoningByTool);

  // Build image configuration from tool parameters.
  const imageConfig: ImageConfig = {
    // For a GIF, "auto" also means that no size is sent: the images API reads a size
    // as the size of each frame and refuses 1024x1024 for 9 frames
    // ("Requested resolution exceeds the current pixel budget").
    aspectRatio: aspectRatioToRequest ?? AUTO_ASPECT_RATIO,
    size: requestedSize,
    ...(plan.targetDimensions ? { targetDimensions: plan.targetDimensions } : {}),
  };

  if (tool.autoSizeFromInput) {
    console.log("[break-comic] request size/aspect", {
      requestedSize,
      aspect: imageConfig.aspectRatio,
      inputResolution: autoSizeResolution,
    });
  }

  const progressStartedAt = getNowMs();
  onProgressStart(resolveEstimatedDurationMs(generationTiming, promptDurationKey, toolDurationKey));
  onPhase(0);

  const editOptions: EditImageOptions = {
    signal,
    imageConfig,
    reasoningLevel: reasoningLevelForRequest,
    quality: resolveToolQuality(tool, toolModel ?? null, qualityByTool),
    imageLabels,
    editImageCount: requiresEditImage && targetImageData ? 1 : 0,
    ...(asksForGif ? { outputFormat: "gif" as const } : {}),
    targetSlotPageLabel,
    onResponse: onOpenRouterResponse,
    beforeRequest: beforeOpenRouterRequest,
  };
  const result = await editImage(
    sourceImages,
    prompt,
    resolvedApiKey as string,
    modelIdForRequest,
    editOptions,
  );

  if (toolModel?.tokenPricing) {
    // Whether the token rules in lib/imageCostEstimate.ts still fit what the
    // provider bills: predicted from the pixels actually sent, next to the
    // call's own usage block. Input tokens should match exactly.
    const referenceDimensions = await Promise.all(referenceImageData.map(getImageDimensions));
    const predicted = estimateImageRunCostUsd(
      toolModel.tokenPricing,
      [
        ...(targetImageData && targetImageResolution ? [targetImageResolution] : []),
        ...referenceDimensions.filter((d): d is { width: number; height: number } => !!d),
      ],
      predictOutputPixels(plan, planInput),
    );
    console.log("[cost-estimate] predicted vs actual", {
      predicted,
      actualCost: result.cost,
      usage: result.usage ?? null,
      requestedSize,
      targetDimensions: plan.targetDimensions ?? null,
    });
  }

  const returnedImages = result.images?.length ? result.images : [result.imageData];
  // A letterboxed Scale Up comes back as the padded canvas; the picture is cut
  // out of it before anything else sees it.
  const unpaddedImages =
    upscaleTarget && letterbox
      ? await Promise.all(
          returnedImages.map((image) => cropLetterboxedResult(image, upscaleTarget, letterbox)),
        )
      : returnedImages;
  processedImages = await Promise.all(
    unpaddedImages.map((image) => applyPostProcessingPipeline(image, tool.postProcessingFunctions)),
  );
  processedImageData = processedImages[0];
  durationMs = result.duration;
  cost = result.cost;
  model = result.model;
  generationText = result.text ?? null;

  if (returnedImages.length > 1) {
    console.log("[break-comic] model returned multiple images", {
      toolId: tool.id,
      imagesReturned: returnedImages.length,
    });
  }

  if (isBreakComic && resolvedApiKey) {
    onPhase(1);
    // The cleanup-edit image call carries no caption JSON (and some image
    // models can't return image+text in one turn), so transcribe
    // the captions from the ORIGINAL page in a separate cheap text call.
    // Reading order matches the edited sheet because the edit preserves the
    // page layout.
    const captionsResult = await generateText(
      [sourceImages[0]],
      BREAK_COMIC_CAPTIONS_PROMPT,
      resolvedApiKey,
      { signal, modelId: BREAK_COMIC_TEXT_MODEL, onResponse: onOpenRouterResponse },
    );
    console.log("[break-comic] captions call result", {
      model: captionsResult.model,
      textChars: captionsResult.text.length,
      cost: captionsResult.cost,
    });
    generationText = captionsResult.text;
    durationMs += captionsResult.duration;
    cost += captionsResult.cost;
  }

  return {
    processedImageData,
    processedImages,
    durationMs,
    cost,
    model,
    generationText,
    reasoningLevelForRequest,
    prompt,
    promptDurationKey,
    toolDurationKey,
    requestedSize,
    targetImageResolution,
    progressStartedAt,
    shouldRefreshCredits: !canRunWithoutApiKey,
  };
}

/** A plan takes PNG, JPEG and WebP, and the editor opens whatever the browser can show. */
const toPlanImage = async (dataUrl: string): Promise<string> =>
  ["png", "jpeg", "webp"].includes(sniffDataUrlType(dataUrl)) ? dataUrl : redrawAsPng(dataUrl);

/** One request to the person's own plan. Nothing here asks again after a failure. */
const makeImageWithSubscription = async (
  host: ISubscriptionHost | null | undefined,
  model: SubscriptionModelInfo,
  request: {
    prompt: string;
    images: string[];
    editImageCount: number;
    aspectRatio: string | undefined;
    signal: AbortSignal;
  },
): Promise<string> => {
  const providerId = model.subscriptionProvider;
  if (!host) {
    throw new SubscriptionError(providerId, {
      code: "not-installed",
      message: `${model.name} is not available here.`,
    });
  }
  const tooMany = describeTooManyInputImages(
    model.id,
    request.images.length,
    request.editImageCount,
  );
  if (tooMany) throw new SubscriptionError(providerId, { code: "bad-input", message: tooMany });
  return host.makeImage(
    {
      providerId,
      prompt: request.prompt,
      images: await Promise.all(request.images.map(toPlanImage)),
      aspectRatio: request.aspectRatio,
    },
    { signal: request.signal },
  );
};

const getNowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
