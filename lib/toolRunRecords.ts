import type { ImageRecord, ToolDefinition } from "../types";
import type { IBloomHostBookImage } from "../services/host/BloomHostBridge";
import { getStyleIdFromImageRecord, getStyleIdFromParams } from "./artStyles";
import { hashString } from "./generationTiming";
import { ensureDataUrl, getImageDimensions, getMimeTypeFromUrl } from "./imageUtils";
import type { RunToolOnImageResult } from "./runToolOnImage";

/**
 * The records that a tool run reads and writes: a picture of the book as the host
 * described it, the copy of that picture kept in history before it is replaced, and
 * the result. The editor's window and a run without a window (lib/headlessRuns.ts)
 * both make them here, so history looks the same whichever of them made it.
 */

/** A new id for a history record. */
export const createRecordId = () => Math.random().toString(36).substring(2, 9);

/** The record of a picture known only by its URL; `index` tells equal URLs apart. */
export const buildBookImageEntry = (url: string, index: number): ImageRecord => ({
  id: `env-${index}-${hashString(url)}`,
  parentId: null,
  imageData: url,
  imageFileName: null,
  toolId: "bookImages",
  parameters: {},
  sourceStyleId: null,
  durationMs: 0,
  cost: 0,
  model: "",
  timestamp: 0,
  promptUsed: "",
  sourceSummary: { kind: "bookImage" },
  resolution: undefined,
  isStarred: false,
  origin: "bookImages",
});

/** The record of a slot of the book, with what the host said of it. */
export const buildHostBookImageRecord = (
  image: Pick<IBloomHostBookImage, "id" | "src"> &
    Partial<Pick<ImageRecord, "credits" | "suggestedTarget">>,
  index: number,
): ImageRecord => ({
  ...buildBookImageEntry(image.src.trim(), index),
  id: image.id.trim(),
  credits: image.credits ?? null,
  suggestedTarget: image.suggestedTarget ?? null,
});

/**
 * The record that keeps a book image's bytes in history, so that they survive the
 * replacement of the picture in the book. Fetches the bytes.
 */
export const buildBookOriginalRecord = async (source: ImageRecord): Promise<ImageRecord> => {
  const imageData = await ensureDataUrl(source.imageData);
  const resolution = source.resolution ?? (await getImageDimensions(imageData));
  // ensureDataUrl embeds the fetched blob's MIME in the data URL, so this is
  // the first point at which a host-served book image's format is knowable.
  const sourceMime = source.sourceMime ?? getMimeTypeFromUrl(imageData);
  return {
    id: createRecordId(),
    parentId: null,
    // Ties the snapshot to its book slot: dedupes repeat edits of the same
    // image, and makes the snapshot assignable back to the slot (revert).
    incomingSlotId: source.id,
    imageData,
    toolId: "bookImages",
    parameters: {},
    sourceStyleId: null,
    durationMs: 0,
    cost: 0,
    model: "",
    timestamp: Date.now(),
    promptUsed: "",
    sourceSummary: { kind: "originalBookImage" },
    resolution,
    isStarred: false,
    origin: "bookOriginal",
    name: source.name ?? null,
    credits: source.credits ?? null,
    sourceMime,
    suggestedTarget: source.suggestedTarget ?? null,
  };
};

/** The original that history already keeps for a book image, if any. */
export const findBookOriginalRecord = (
  history: readonly ImageRecord[],
  source: ImageRecord,
): ImageRecord | undefined =>
  history.find((item) => item.origin === "bookOriginal" && item.incomingSlotId === source.id);

export interface ToolRunRecordArgs {
  tool: ToolDefinition;
  params: Record<string, string>;
  imageData: string;
  runResult: Pick<
    RunToolOnImageResult,
    "durationMs" | "cost" | "model" | "reasoningLevelForRequest" | "prompt"
  >;
  /** The image that was edited; null when the tool edits none. */
  targetImage: ImageRecord | null;
  /** The references that were sent. */
  references: readonly ImageRecord[];
  parentId: string | null;
  /** The book slot the result is for, if any. */
  incomingSlotId: string | undefined;
}

/** The record of one image that a tool run made. */
export const buildToolRunRecord = async (args: ToolRunRecordArgs): Promise<ImageRecord> => {
  const { tool, params, imageData, runResult, targetImage, references } = args;
  const referenceStyleId =
    references
      .map((item) => getStyleIdFromImageRecord(item))
      .find((styleId): styleId is string => Boolean(styleId)) || null;
  return {
    id: createRecordId(),
    parentId: args.parentId,
    incomingSlotId: args.incomingSlotId,
    imageData,
    toolId: tool.id,
    parameters: params,
    durationMs: runResult.durationMs,
    cost: runResult.cost,
    model: runResult.model,
    reasoningLevel: runResult.reasoningLevelForRequest,
    timestamp: Date.now(),
    promptUsed: runResult.prompt,
    sourceStyleId:
      getStyleIdFromParams(params) ||
      getStyleIdFromImageRecord(targetImage) ||
      referenceStyleId ||
      null,
    sourceSummary: {
      kind: "toolRun",
      editImageCount: targetImage ? 1 : 0,
      referenceImageCount: references.length,
    },
    resolution: await getImageDimensions(imageData),
    isStarred: false,
    sourceMime: getMimeTypeFromUrl(imageData),
    // Credits carry only when the source image was edited; a reference-only or
    // from-scratch generation is a new work and must not inherit anyone's credits.
    credits: targetImage?.credits ?? null,
  };
};
