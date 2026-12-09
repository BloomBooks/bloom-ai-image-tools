import type {
  GenerationTimingState,
  ImageRecord,
  ModelImageQuality,
  ModelReasoningLevel,
} from "../types";
import type { OpenRouterResponseRecord } from "../services/openRouterService";
import { TOOLS } from "../components/tools/tools-registry";
import { createToolParamDefaults, fillArtStyleParams } from "../components/tools/toolParams";
import { IMAGE_KIND_FROM_USER_PARAM, IMAGE_KIND_PARAM } from "./imageKind";
import { createUploadedImageRecord, getImageDimensions, prepareImageBlob } from "./imageUtils";
import { isLocalDummyModelOffered } from "./localModels";
import { getModelInfoById } from "./modelsCatalog";
import { runToolOnImage } from "./runToolOnImage";
import { getReferenceConstraints } from "./toolHelpers";
import { deriveToolRunOutput, type ToolRunOutput } from "./toolRunOutput";

/**
 * Test hook `window.__bloomModelEvalRun(request)`: runs one tool on one model
 * the way the Go button does, without the UI, and resolves with what the run
 * stored. tests/model-evals/model-evals.spec.ts drives it, several calls at
 * once. ImageToolsWorkspace installs it under the rule that offers the Local
 * Dummy model (see canRunModelEval).
 *
 * It shares the Go button's code from the input images onward: the images
 * become records as uploads do (createUploadedImageRecord), the parameters
 * start from the tool's defaults and fill art styles as a submit does
 * (fillArtStyleParams), runToolOnImage normalizes the images, shrinks the
 * references, plans the request and runs Improve Quality's scale-up, and
 * deriveToolRunOutput cuts pieces or encodes a GIF. Differences from Go: no
 * host book slot (so no container size or slot label), no analytics event,
 * nothing is added to history, and the Image Kind counts as the user's pick
 * exactly when `params` names it.
 */
export interface ModelEvalRunRequest {
  toolId: string;
  /** Parameter values that differ from the tool's defaults, as the controls hold them. */
  params?: Record<string, string>;
  /** The image to edit; required by a tool that edits an image. */
  targetImage?: ModelEvalInputImage;
  referenceImages?: ModelEvalInputImage[];
  modelId: string;
  /** Overrides the reasoning level the app holds for this tool. */
  reasoningLevel?: ModelReasoningLevel;
  /** Overrides the quality the app holds for this tool. */
  quality?: ModelImageQuality;
}

export interface ModelEvalInputImage {
  dataUrl: string;
  /**
   * A character name, sent to the model beside the image the way a named
   * character in the strip is. Leave it out for an image that stands for an
   * upload, which has no name.
   */
  name?: string;
}

export type ModelEvalResultRole = "result" | "piece" | "source-sheet";

export interface ModelEvalRunResult {
  /** The images the run stored, in the order Go stores them: the sheet first, then the pieces. */
  results: { dataUrl: string; width: number; height: number; role: ModelEvalResultRole }[];
  /** Every OpenRouter response this run received, in order. The Local Dummy makes none. */
  requests: OpenRouterResponseRecord[];
  /** The message Go would show in its error banner, or null. */
  error: string | null;
  /** From the call until the stored images were ready. */
  seconds: number;
  /** The prompt the app recorded on the results, or null when the run failed first. */
  promptUsed: string | null;
  /** The model ids the app recorded on the results. */
  modelRecorded: string[];
  /** The model's name as the tool's model picker shows it. */
  modelShown: string | null;
}

/** What the run takes from the app as it stands when the hook is called. */
export interface ModelEvalRunContext {
  apiKey: string | undefined;
  useEnvDefaultModelId: boolean;
  reasoningByTool: Record<string, ModelReasoningLevel>;
  qualityByTool: Record<string, ModelImageQuality>;
  selectedArtStyleId: string | null;
  generationTiming: GenerationTimingState;
}

declare global {
  interface Window {
    __bloomModelEvalRun?: (request: ModelEvalRunRequest) => Promise<ModelEvalRunResult>;
  }
}

/**
 * Whether the hook may run on this page: the rule that offers the Local Dummy
 * model, so a localhost page only, and inside Bloom only when the host shows
 * developer tools (Bloom serves the editor from localhost to every user). The
 * host can give its verdict after the hook is installed, so the hook checks
 * again on every call.
 */
export const canRunModelEval = () => typeof window !== "undefined" && isLocalDummyModelOffered();

let inputImageCount = 0;

const toInputRecord = async (image: ModelEvalInputImage): Promise<ImageRecord> => {
  const blob = await (await fetch(image.dataUrl)).blob();
  inputImageCount += 1;
  const record = createUploadedImageRecord(
    await prepareImageBlob(blob),
    `model-eval-input-${inputImageCount}`,
  );
  return image.name ? { ...record, name: image.name } : record;
};

const describeOutput = (output: ToolRunOutput) => {
  switch (output.kind) {
    case "single":
      return [{ dataUrl: output.imageData, role: "result" as const }];
    case "split":
      return [
        ...(output.sheet
          ? [{ dataUrl: output.sheet.imageData, role: "source-sheet" as const }]
          : []),
        ...output.pieces.map((piece) => ({ dataUrl: piece.imageData, role: "piece" as const })),
      ];
    case "gif":
      return [
        { dataUrl: output.gifImageData, role: "result" as const },
        ...(output.sheetImageData
          ? [{ dataUrl: output.sheetImageData, role: "source-sheet" as const }]
          : []),
      ];
  }
};

export async function runModelEvalCase(
  request: ModelEvalRunRequest,
  context: ModelEvalRunContext,
): Promise<ModelEvalRunResult> {
  const startedAt = performance.now();
  const requests: OpenRouterResponseRecord[] = [];
  const toolModel = getModelInfoById(request.modelId) ?? null;
  const failed = (message: string, promptUsed: string | null = null): ModelEvalRunResult => ({
    results: [],
    requests,
    error: message,
    seconds: (performance.now() - startedAt) / 1000,
    promptUsed,
    modelRecorded: [],
    modelShown: toolModel?.name ?? null,
  });

  const tool = TOOLS.find((candidate) => candidate.id === request.toolId);
  if (!tool) return failed(`No tool has the id "${request.toolId}".`);
  if (!toolModel) return failed(`The model catalog has no model "${request.modelId}".`);

  try {
    const requiresEditImage = tool.editImage !== false;
    const targetImage =
      requiresEditImage && request.targetImage ? await toInputRecord(request.targetImage) : null;
    if (requiresEditImage && !targetImage) {
      return failed("Select an image to edit before applying this tool.");
    }
    const references = await Promise.all((request.referenceImages ?? []).map(toInputRecord));
    const { min, max } = getReferenceConstraints(tool.referenceImages);
    if (references.length < min) {
      return failed("Please add a reference image for this tool (drag from history or upload).");
    }

    const params = fillArtStyleParams(
      tool,
      { ...createToolParamDefaults()[tool.id], ...request.params },
      context.selectedArtStyleId,
    );
    const signal = new AbortController().signal;
    const runResult = await runToolOnImage({
      tool,
      toolModel,
      requiresEditImage,
      targetImage,
      params: {
        ...params,
        [IMAGE_KIND_FROM_USER_PARAM]: request.params?.[IMAGE_KIND_PARAM] ? "true" : "false",
      },
      constrainedReferences: references.slice(0, max),
      reasoningByTool: request.reasoningLevel
        ? { ...context.reasoningByTool, [tool.id]: request.reasoningLevel }
        : context.reasoningByTool,
      qualityByTool: request.quality
        ? { ...context.qualityByTool, [tool.id]: request.quality }
        : context.qualityByTool,
      generationTiming: context.generationTiming,
      resolvedApiKey: context.apiKey,
      useEnvDefaultModelId: context.useEnvDefaultModelId,
      signal,
      onProgressStart: () => {},
      onPhase: () => {},
      onOpenRouterResponse: (record) => requests.push(record),
    });
    let output: ToolRunOutput;
    try {
      output = await deriveToolRunOutput({
        tool,
        params,
        processedImages: runResult.processedImages,
        generationText: runResult.generationText,
        signal,
      });
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error), runResult.prompt);
    }
    const seconds = (performance.now() - startedAt) / 1000;

    const results = await Promise.all(
      describeOutput(output).map(async ({ dataUrl, role }) => ({
        dataUrl,
        role,
        ...(await getImageDimensions(dataUrl)),
      })),
    );
    return {
      results,
      requests,
      error: null,
      seconds,
      promptUsed: runResult.prompt,
      modelRecorded: [runResult.model],
      modelShown: toolModel.name,
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
