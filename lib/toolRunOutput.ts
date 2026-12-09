import type { ToolDefinition } from "../types";
import { createAnimatedGif } from "./animatedGif";
import { isGifDataUrl, setFinalGifFrameDelay } from "./gifBytes";
import { BREAK_COMIC_MERGE_MARGIN_RATIO } from "./breakComic";
import { captionLeadingNumber, parseCaptionArray, stripLeadingTitle } from "./captionExtraction";
import { parseGifEnding, parseGifFrameCount } from "./gifAnimationPrompt";
import { extractDerivedImageItems } from "./toolDerivedResults";

/**
 * Whether a run of this tool ends by cutting what the model made into pieces.
 * Extract Cast of Characters does so only when its "split into separate files"
 * box is ticked.
 */
export const toolRunSplitsResult = (tool: ToolDefinition, params: Record<string, string>) =>
  tool.derivedResultMode === "split-images" &&
  (tool.id !== "extract_cast_of_characters" || params.splitIntoSeparateFiles === "true");

/** How long a one-way GIF shows its end state before it repeats. */
const ONE_WAY_FINAL_FRAME_DELAY_MS = 1200;

export interface ToolRunPiece {
  imageData: string;
  caption: string | null;
  /** True when the piece must record no cost, because another record already carries it. */
  zeroCost: boolean;
}

/**
 * The images one tool run stores, worked out from what the model returned.
 *
 * - "single": one image, stored as it came back. That is every tool without a
 *   derivedResultMode, and Extract Cast of Characters when it does not split.
 * - "split": pieces cut from the returned sheet (or the model's own several
 *   images), plus the unsplit sheet when the tool keeps it.
 * - "gif": the animation encoded from the sheet's frames, plus the sheet when
 *   the tool keeps it.
 */
export type ToolRunOutput =
  | { kind: "single"; imageData: string; extraDurationMs: number }
  | {
      kind: "split";
      sheet: { imageData: string; caption: string | null } | null;
      /** In panel-number order when the captions number them, else reading order. */
      pieces: ToolRunPiece[];
      modelReturnedMultipleImages: boolean;
      /** The caption count, when the split and the transcribed captions disagree on it. */
      mismatchedCaptionCount: number | null;
      /** Time the splitter took, on top of the generation. */
      extraDurationMs: number;
    }
  | {
      kind: "gif";
      gifImageData: string;
      sheetImageData: string | null;
      extraDurationMs: number;
    };

export interface DeriveToolRunOutputArgs {
  tool: ToolDefinition;
  params: Record<string, string>;
  /** RunToolOnImageResult.processedImages: every image the model returned, post-processed. */
  processedImages: string[];
  /** RunToolOnImageResult.generationText: the caption JSON for a tool that reads captions. */
  generationText: string | null;
  signal?: AbortSignal;
}

/**
 * Turns what runToolOnImage returned into the images the run stores. The Go
 * button (handleApplyTool in components/ImageToolsWorkspace.tsx) stores what
 * this returns, and the model-eval hook `__bloomModelEvalRun` reports it.
 */
export async function deriveToolRunOutput(args: DeriveToolRunOutputArgs): Promise<ToolRunOutput> {
  const { tool, params, processedImages, generationText, signal } = args;
  const processedImageData = processedImages[0];

  const cutsSheet =
    tool.id !== "extract_cast_of_characters" || params.splitIntoSeparateFiles === "true";
  if (!tool.derivedResultMode || !cutsSheet) {
    return { kind: "single", imageData: processedImageData, extraDurationMs: 0 };
  }

  // A model that makes the GIF itself (ModelInfo.makesAnimatedGif) returns
  // the finished animation, so there is no sheet to cut. Only a one-way
  // action's end state is held, as for an encoded sheet.
  if (tool.derivedResultMode === "animated-gif" && isGifDataUrl(processedImageData)) {
    return {
      kind: "gif",
      gifImageData:
        parseGifEnding(params.ending) === "one-way"
          ? setFinalGifFrameDelay(processedImageData, ONE_WAY_FINAL_FRAME_DELAY_MS)
          : processedImageData,
      sheetImageData: null,
      extraDurationMs: 0,
    };
  }

  // Captions arrive in the generation's text channel as a JSON array, one
  // per panel in reading order. Parse them first so we can tell the
  // splitter exactly how many pieces to produce (the AI grid's connectivity
  // varies run to run, so we merge over-split fragments down to this count).
  const parsedCaptions = tool.captionsFromTextChannel ? parseCaptionArray(generationText) : null;

  // The transcriber sometimes returns the page's title/heading as the
  // first entry, ahead of the numbered panel captions. Drop it so the
  // per-panel count and index-pairing line up with the actual panels (the
  // full list, title included, still rides on the kept sheet below).
  const panelCaptions = parsedCaptions ? stripLeadingTitle(parsedCaptions) : null;

  // If the model already returned several images (an interleaved image
  // model can emit one per panel instead of a single grid), use those
  // directly as the pieces. Otherwise split the single returned sheet
  // ourselves.
  const modelReturnedMultipleImages = processedImages.length > 1;
  let imageDataItems: string[];
  let extraDurationMs = 0;
  if (modelReturnedMultipleImages) {
    imageDataItems = processedImages;
    console.log("[break-comic] using model's returned images as pieces (no split)", {
      toolId: tool.id,
      pieceCount: imageDataItems.length,
    });
  } else {
    const derivedItemsResult = await extractDerivedImageItems(processedImageData, {
      signal,
      preferSeparatedSubjects: tool.id === "extract_cast_of_characters",
      preferComponents: tool.splitByComponents,
      // Small margin so adjacent panels stay separate: over-splitting is
      // recoverable (mergeNearestUntil collapses fragments down to the
      // known panel count) but under-splitting two fused panels usually
      // is not. See BREAK_COMIC_MERGE_MARGIN_RATIO.
      componentMergeMarginRatio: tool.splitByComponents
        ? BREAK_COMIC_MERGE_MARGIN_RATIO
        : undefined,
      targetPieceCount: tool.splitByComponents ? (panelCaptions?.length ?? undefined) : undefined,
      // Break-comic asks the generator to draw magenta frames; when present
      // they drive the split directly (falls back to whitespace inference
      // if the generator didn't draw usable frames).
      detectColoredFrames: tool.splitByComponents,
      // Animation sheets are cut along the uniform grid the prompt
      // mandated, keeping each full cell so the subject stays registered
      // frame to frame.
      uniformGridFrameCount:
        tool.derivedResultMode === "animated-gif"
          ? parseGifFrameCount(params.frameCount)
          : undefined,
    });
    extraDurationMs = derivedItemsResult.durationMs;
    imageDataItems = derivedItemsResult.imageDataItems;
    console.log("[ExtractCast/debug] extractDerivedImageItems result", {
      toolId: tool.id,
      itemCount: imageDataItems.length,
    });
  }

  if (tool.derivedResultMode === "animated-gif") {
    const gifImageData = await createAnimatedGif(imageDataItems, {
      delayMs: 140,
      repeat: 0,
      // One-way actions hold their end state before the repeat wraps
      // around, so the restart doesn't read as an abrupt strobe.
      finalDelayMs:
        parseGifEnding(params.ending) === "one-way" ? ONE_WAY_FINAL_FRAME_DELAY_MS : undefined,
    });
    // The raw sprite sheet is kept next to the GIF so a bad animation can be
    // diagnosed at a glance (badly drawn vs badly cut). There is no single
    // sheet when the model returned per-frame images.
    return {
      kind: "gif",
      gifImageData,
      sheetImageData:
        tool.keepDerivedSourceSheet && !modelReturnedMultipleImages ? processedImageData : null,
      extraDurationMs,
    };
  }

  const pieceCount = imageDataItems.length;

  if (tool.captionsFromTextChannel) {
    console.log("[break-comic] CAPTION DIAGNOSIS", {
      textChannelReturned: Boolean(generationText),
      textChannelLength: generationText?.length ?? 0,
      textChannelPreview: generationText ? generationText.slice(0, 400) : null,
      parsedCaptionCount: parsedCaptions?.length ?? null,
      titleStripped: (parsedCaptions?.length ?? 0) !== (panelCaptions?.length ?? 0),
      panelCaptionCount: panelCaptions?.length ?? null,
      panelCaptionPreviews: panelCaptions?.map((c) => c.slice(0, 45)) ?? null,
      pieceCountFromSplit: pieceCount,
      countsMatch: panelCaptions?.length === pieceCount,
      splitByComponents: Boolean(tool.splitByComponents),
      modelReturnedMultipleImages,
    });
  }

  // Captions attach per piece ONLY when the counts match; otherwise the split
  // and the caption list disagree and index-pairing would attach text to the
  // wrong picture. The full text stays on the sheet either way.
  let pieceCaptions: string[] = [];
  let mismatchedCaptionCount: number | null = null;
  if (panelCaptions && panelCaptions.length === pieceCount) {
    pieceCaptions = panelCaptions;
    console.log("[break-comic] captions from text channel", {
      pieces: pieceCount,
      withText: panelCaptions.filter((caption) => caption.trim().length > 0).length,
    });
  } else if (tool.captionsFromTextChannel && panelCaptions && panelCaptions.length > 0) {
    mismatchedCaptionCount = panelCaptions.length;
    console.warn("[break-comic] caption/piece count mismatch — text kept on sheet only", {
      pieces: pieceCount,
      captions: panelCaptions.length,
    });
  }

  // The unsplit grid sheet is kept when the tool asks for it: it carries the
  // real generation cost, and the whole caption list so the text is
  // recoverable even if per-piece alignment failed. When the model returned
  // separate images there is no single grid sheet to keep.
  const sheet =
    tool.keepDerivedSourceSheet && !modelReturnedMultipleImages
      ? {
          imageData: processedImageData,
          caption: parsedCaptions && parsedCaptions.length ? parsedCaptions.join("\n\n") : null,
        }
      : null;

  // Avoid double-charging. When the model returned separate images, the whole
  // generation cost lands on the first piece and the rest are zeroed. When we
  // split a single grid sheet (which carries the cost) every piece is zeroed.
  let pieces: ToolRunPiece[] = imageDataItems.map((imageData, index) => ({
    imageData,
    caption: pieceCaptions[index]?.trim() || null,
    zeroCost: modelReturnedMultipleImages ? index > 0 : Boolean(tool.keepDerivedSourceSheet),
  }));

  // Order the pieces by the panel number in their caption ("1.", "2.", …)
  // when present, so the strip reads 1→N even if the page laid the panels out
  // in a different physical order. Stable: pieces without a number keep their
  // reading-order position, sorted after the numbered ones.
  if (tool.captionsFromTextChannel) {
    pieces = pieces
      .map((piece, index) => ({ piece, index, number: captionLeadingNumber(piece.caption) }))
      .sort((a, b) => {
        const aNumber = a.number ?? Number.POSITIVE_INFINITY;
        const bNumber = b.number ?? Number.POSITIVE_INFINITY;
        return aNumber !== bNumber ? aNumber - bNumber : a.index - b.index;
      })
      .map((entry) => entry.piece);
  }

  return {
    kind: "split",
    sheet,
    pieces,
    modelReturnedMultipleImages,
    mismatchedCaptionCount,
    extraDurationMs,
  };
}
