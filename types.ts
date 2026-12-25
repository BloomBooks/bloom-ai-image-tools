import type { ElementType, ReactNode } from "react";
import type { ImageSizeTier } from "./lib/imageSizes";
import type { ImageSourceSummary } from "./lib/imageSourceSummary";

export interface ToolParameter {
  name: string;
  label: string;
  type:
    | "text"
    | "select"
    | "textarea"
    | "art-style"
    | "aspect-ratio"
    | "size"
    | "checkbox"
    | "target-resolution";
  options?: string[];
  /** What a select parameter's options mean, keyed by the option's English value. */
  optionDetails?: Record<string, ToolOptionDetail>;
  placeholder?: string;
  defaultValue?: string;
  optional?: boolean;
  artStyleCategories?: string[];
  /** When true, the "None" art style option is excluded (for art-style type only). */
  excludeNoneStyle?: boolean;
  /** Art style IDs to omit from the picker (for art-style type only). */
  excludeArtStyleIds?: string[];
}

export interface ToolOptionDetail {
  /** Shown as the option's tooltip in the menu; translated like the option's label. */
  description?: string;
}

export type ToolParams = Record<string, string>;
export type ToolParamsById = Record<string, ToolParams>;

export type ToolDerivedResultMode = "split-images" | "animated-gif";

export interface GeneratedTextResult {
  toolId: string;
  text: string;
  durationMs: number;
  cost: number;
  model: string;
  promptUsed: string;
}

export type ModelReasoningLevel = "default" | "none" | "low" | "medium" | "high";

/**
 * The `quality` values OpenAI's images API takes, as OpenRouter forwards them.
 * "auto" is the model's own default and is what a request carries when nobody
 * has picked.
 */
export type ModelImageQuality = "auto" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * Last-measured generation cost and duration for a tool/model/reasoning/size
 * combination. Time scales roughly with price, so both live under one key.
 */
export interface MeasuredStats {
  cost: number;
  durationMs: number;
}

export interface ModelInfo {
  id: string;
  /**
   * Optional fallback OpenRouter model key. We send both `id` and `fallbackId`
   * to OpenRouter as a `models` array, and OpenRouter uses the first one that
   * works. This mainly handles the "preview" lifecycle: a model is first
   * published under a `...-preview` key and later republished without it. By
   * listing the successor key here, the app keeps working when the preview key
   * is retired — no code change needed.
   */
  fallbackId?: string;
  /**
   * Keys of models that this entry took the place of in the catalog. A tool
   * whose saved model is one of these runs on this entry, so a user who picked
   * the old model moves to its successor instead of to the catalog default.
   */
  replaces?: string[];
  name: string;
  description: string;
  /**
   * Human-readable price line for a model with a fixed per-image price, shown
   * in the model menu. Omitted for a model priced by tokens (`tokenPricing`),
   * whose line is computed per run instead.
   */
  pricing?: string;
  /**
   * Which OpenRouter endpoint serves this model. Most catalog entries are chat
   * models that emit an image as part of a conversation, so the default is
   * "chat/completions". A dedicated image model (the GPT Image 2.5 keys) is
   * served only by the images API and rejects chat/completions outright:
   * "... is an image generation model and cannot be used with the
   * chat/completions endpoint. Use the /api/v1/images endpoint instead."
   * `GET /api/v1/images/models` lists every key the images API serves, with
   * the parameters each one takes.
   */
  openRouterEndpoint?: "chat/completions" | "images";
  /**
   * Numeric per-image price in USD, parallel to the human-readable `pricing`
   * string. Batch cost estimates (N ticked images × this value) need a number
   * to multiply, so this exists rather than parsing `pricing` at display time.
   * Omitted for models with no fixed per-image price (e.g. free/local models)
   * and for models priced by tokens, which carry `tokenPricing` instead.
   */
  pricePerImageUsd?: number;
  /**
   * Per-image price in USD for each size tier, for a model whose price
   * depends on the size it draws. A run's estimate takes the price for the tier
   * it will ask for, and falls back to `pricePerImageUsd` for a tier not
   * listed here.
   */
  pricePerImageUsdBySize?: Partial<Record<ImageSizeTier, number>>;
  /**
   * Per-token rates for a model whose price depends on the pixels it is shown
   * and the pixels it draws (the GPT Image 2.5 keys). With this present the UI
   * computes an estimate for the run it is about to make, from the images
   * attached and the size it will request (lib/imageCostEstimate.ts), instead
   * of showing `pricing`. The rates are OpenRouter's published ones, confirmed
   * to the cent against real calls in MODEL-COSTS.md.
   */
  tokenPricing?: {
    textInputUsdPerMillion: number;
    imageInputUsdPerMillion: number;
    outputUsdPerMillion: number;
  };
  default?: boolean;
  badge?: string;
  /**
   * Which size parameter this model's API takes, named as the API names it.
   * Each one wants a different kind of value and obeys different rules, so the
   * request path resolves the desired size per family rather than by one shared
   * rule (see resolveImageSizeRequest):
   *
   * - "image_config.image_size" takes a tier token, "1K" / "2K" / "4K", capped
   *   by `maxImageSize`. The Gemini keys.
   * - "size" takes WIDTHxHEIGHT and constrains it: edges a multiple of 16, no
   *   edge above 3840, no more than 3:1, and a total pixel count between
   *   655,360 and 8,294,400. The GPT Image 2.5 keys.
   *
   * Omit it for a model that takes no size parameter; the request then carries
   * no size at all. (The size picker itself is governed by `maxImageSize`, see
   * getSizeTokenOptionsForModel.)
   */
  sizeParameter?: "image_config.image_size" | "size";
  /**
   * The reasoning levels this model actually accepts, which is what the picker
   * offers. Omit it for a model that takes no reasoning parameter at all (the
   * images API has none), and the picker shows no reasoning control.
   *
   * The levels are per model, not per family: `GET /api/v1/models/<id>/endpoints`
   * says whether a key lists `reasoning` among its `supported_parameters`, and
   * beyond that the levels differ: one key rejects `effort: "none"` with a 400,
   * and another has only two thinking levels, so three of the five names would
   * buy the same request. So each entry lists its own.
   */
  reasoningLevels?: ModelReasoningLevel[];
  /** Where the picker starts, which must be one of `reasoningLevels`. */
  initialReasoningLevel?: ModelReasoningLevel;
  /**
   * The `quality` values this model takes, which is what the picker offers.
   * Only the images-API keys (GPT Image 2.5) take one; omit it for every other
   * model and the picker shows no quality control and the request carries none.
   * A picked value is sent as `quality` by editImageViaImagesApi.
   */
  qualityLevels?: ModelImageQuality[];
  /**
   * The model returns an animated GIF when the images API is sent
   * `output_format: "gif"` (OpenRouter's `GET /api/v1/images/models` lists
   * "gif" among the key's `output_format` values). Make GIF then asks it for
   * the GIF directly instead of for a sprite sheet that the app cuts into
   * frames. Such a model picks its own frame count and timing.
   */
  makesAnimatedGif?: boolean;
  /**
   * Sent no aspect ratio, the model returns an edit in the shape of the image
   * being edited, whatever its ratio. The run then sends no ratio for an edit
   * whose shape follows its image (ImageRequestPlan.shapeLeftToModel), because
   * sent the nearest ratio on its list the model redraws the picture to fill
   * that shape, moving everything in it.
   */
  keepsSourceShape?: boolean;
  /**
   * The model takes no size of any kind and decides how large its images are. The run then
   * asks for none, and the tools show no size control.
   */
  choosesOutputSize?: boolean;
  supportedAspectRatios?: string[];
  /**
   * Highest `image_config.image_size` tier this model accepts. A request above
   * it is a 400 from OpenRouter, not a downscaled image, so the run path clamps
   * to this value and the size picker hides the tiers above it. Measured per
   * model key against OpenRouter; re-measure when a key moves to a new snapshot,
   * because the ceiling belongs to the snapshot, not to the family. Omit only
   * for models that ignore `image_config` altogether (they take pixel sizes).
   */
  maxImageSize?: ImageSizeTier;
  /**
   * The most input images this model takes in one request, counting the image
   * being edited along with the references. From `input_references` in
   * OpenRouter's `GET /api/v1/images/models` listing (14 for the Gemini keys,
   * 16 for GPT Image 2.5). A request over it is a 400, so the run path refuses
   * it before sending. Omit when the ceiling is unknown, and nothing is checked.
   */
  maxInputImages?: number;
}

export interface ArtStyleDefinition {
  id: string;
  name: string;
  promptDetail: string;
  description: string;
  samplePageUrl?: string;
  sampleImageUrl?: string;
  categories?: string[];
}

export interface ArtStyle extends ArtStyleDefinition {
  previewUrl?: string | null;
  /** Internal asset key used to lazily resolve local preview files. */
  previewAssetKey?: string | null;
}

export interface ToolDefinition {
  id: string;
  title: string;
  description: string;
  group?: "default" | "enhance" | "localize" | "text" | "games" | "more";
  /**
   * Position in a numbered sequence of tools that are run in order (the three localize
   * tools). The UI draws it in front of the title ("2) Change Ethnicity"); it stays out of
   * `title` so the number is not something a translator has to carry.
   */
  stepNumber?: number;
  icon: ElementType;
  parameters: ToolParameter[];
  promptTemplate: (params: Record<string, string>) => string;
  /**
   * Set on a tool that exists to put words into the picture (Change Text, Add
   * Stylized Title). Every other tool's prompt gets a line telling the model to
   * add no text, because GPT Image 2.5 writes captions and labels into images
   * that never asked for them.
   */
  addsTextToImage?: boolean;
  /**
   * What this tool must leave alone, for a tool that changes one thing about an
   * image and keeps the rest. It becomes a closing "change only that; keep these
   * exactly as they are: ..." sentence on the prompt.
   *
   * Written per tool rather than shared, because the list is what makes it
   * work: OpenAI's image prompting guide asks to "separate changes from
   * constraints" and name the details to preserve. A tool that rebuilds the
   * whole picture (Change Style, Coloring Book, Make Gif) declares none, since
   * for those the rendering is the thing being changed.
   */
  preserveInEdit?: string;
  /**
   * True for the params of a run whose prompt asks the model to redraw what the
   * `preserveInEdit` sentence would freeze, so that run's prompt leaves the
   * sentence out. Omitted: the sentence is always added.
   */
  omitPreserveInEdit?: (params: Record<string, string>) => boolean;
  /**
   * True for a tool whose prompt depends on whether its target image is a line
   * drawing: the run path checks the image's pixels (lib/imageKind.ts) and
   * passes the answer to the prompt template as `resolvedImageKind`.
   */
  detectsImageKind?: boolean;
  actionButtonLabel?: string;
  referenceImages: "0" | "0+" | "1" | "1+";
  outputType?: "image" | "text";
  /**
   * Models this tool may run on, in display order. The first recommended model
   * (see `recommendedModelIds`) is the default; the user can switch to any other
   * id in this list. When omitted, the tool falls back to the shared default
   * list (all image-capable catalog models, the catalog default recommended).
   */
  modelIds?: string[];
  /**
   * Ordered subset of `modelIds` considered "recommended". May be empty (no
   * preference). The first entry is the tool's default model. Options are shown
   * default-first, then other recommended models, then remaining allowed ones.
   */
  recommendedModelIds?: string[];
  /**
   * Model ids to exclude for this tool even when they're in the default list
   * (e.g. a model that produces bad results for this specific task).
   */
  disallowedModelIds?: string[];
  /**
   * Models that can do this tool's job, but not well. OpenRouter's menu leaves them out, since it
   * has better ones. A plan of the same family still offers the tool, with a warning, because
   * there the choice is this model or nothing.
   */
  weakModelIds?: string[];
  editImage?: boolean; // Defaults to true; false means tool generates without editing a base image
  /**
   * Tool runs entirely in the browser with no OpenRouter call (e.g. PDF page
   * rasterization). Local tools don't require authentication and bypass the
   * normal generation pipeline in ImageToolsWorkspace.handleApplyTool.
   */
  localOnly?: boolean;
  /** Optional post-processing pipeline (run sequentially on the returned image). */
  postProcessingFunctions?: string[];
  /** Optional derived output handling for tools that split a generated sheet into assets. */
  derivedResultMode?: ToolDerivedResultMode;
  /**
   * For "split-images" and "animated-gif" tools, also keep the unsplit grid
   * sheet alongside the derived result (instead of discarding it once the
   * pieces / GIF are produced).
   */
  keepDerivedSourceSheet?: boolean;
  /**
   * The generation prompt asks the model to also return per-piece text as a
   * JSON array in its text channel (in the same order as the produced grid).
   * We parse that and store each entry as the matching piece's `caption`.
   */
  captionsFromTextChannel?: boolean;
  /**
   * Split the generated sheet by connected components with a small merge margin
   * (one panel illustration = one piece). Large white gutters keep panels apart
   * while the margin absorbs hairline gaps inside a panel.
   */
  splitByComponents?: boolean;
  /**
   * Force a reasoning level for this tool's image generation, overriding the
   * model default. Use a low level for mechanical tasks (crop/straighten/
   * arrange) so the model doesn't exhaust its token budget "thinking" and fail
   * to return an image.
   */
  imageReasoningLevel?: ModelReasoningLevel;
  /**
   * Request an output size + aspect ratio matched to the input image (rounded
   * up to the nearest supported size tier) instead of the default. Use for
   * tools that decompose a page so a high-res source isn't downscaled.
   */
  autoSizeFromInput?: boolean;
  /**
   * The tool redraws the whole picture in full detail, so a run bills for that
   * detail rather than for its pixels (see DETAILED_EDIT_OUTPUT_TOKENS). Not
   * every tool with a size picker qualifies: Coloring Book asks for a target
   * resolution too, and flat outlines cost what the size table says.
   */
  detailedEdit?: boolean;
  /** Hidden tools without a shape picker can still override their requested aspect ratio. */
  hiddenAspectRatioDefault?: string;
  /** Tools without a size picker can still request a specific output size tier. */
  hiddenSizeDefault?: string;
  /**
   * Eligible for the batch-processing flow: the tool edits a single target
   * image and produces exactly one image result (no `derivedResultMode`
   * split/animation, no multi-file output). See `toolSupportsBatch`.
   */
  allowBatch?: boolean;
  /**
   * Keep the tool's definition here but take it out of the app: a disabled tool
   * is filtered out of `TOOLS`, so it appears in no picker and can be run by
   * nothing. Set it on a tool that is not working well enough to ship yet, so
   * the prompt, model choice and settings survive until it is switched back on.
   */
  disabled?: boolean;
}

export interface EthnicityCategory {
  id: string;
  label: string;
  description: string;
}

/**
 * IP/attribution metadata for an image — the fields Bloom reads/writes via
 * ClearShare. The editor treats the object as opaque: it carries credits along
 * edit chains and hands them back at commit, but never interprets or fills in
 * the fields itself. Any field may be null/empty.
 *
 * Because the editor is a verbatim pass-through, this interface exists to document
 * the host's contract rather than to drive any behaviour here. Keep it in step with
 * Bloom's AiImageEditorApi.ImageCredits.
 */
export interface ImageCredits {
  copyrightNotice?: string | null;
  creator?: string | null;
  /** The Creative Commons license URL. Absent for a custom license or none at all. */
  licenseUrl?: string | null;
  /**
   * The free-text rights statement: for a custom license the license itself, and for
   * a Creative Commons license the extra "license notes" alongside its URL. These are
   * two fields rather than one flattened license string because a CC license can have
   * both, and flattening them lost the notes (Bloom's BL-16603).
   */
  licenseRightsStatement?: string | null;
  attributionUrl?: string | null;
  collectionName?: string | null;
  collectionUri?: string | null;
}

export interface ImageRecordData {
  id: string;
  parentId: string | null;
  incomingSlotId?: string;
  imageData: string; // Base64
  imageFileName?: string | null;
  /**
   * Human-facing text for the image (e.g. an OCR-extracted panel caption).
   * Stored as real text data — distinct from `imageFileName` (storage name) —
   * so it can be edited, persisted, and pasted into apps like Bloom as text.
   */
  caption?: string | null;
  /**
   * Human-assigned name for the subject of the image (e.g. a character's name
   * like "Maria"). Editable below character thumbnails. When this image is used
   * as a reference or edit target, the name is sent alongside the image so the
   * prompt can refer to the person/character by name.
   */
  name?: string | null;
  toolId: string;
  parameters: Record<string, string>;
  sourceStyleId?: string | null;
  durationMs: number;
  cost: number;
  model: string; // Model ID used (e.g., "google/gemini-2.5-flash-image")
  reasoningLevel?: ModelReasoningLevel | null;
  timestamp: number;
  promptUsed: string;
  /** Where this image came from, shown in the info panel's "Sources" block. */
  sourceSummary?: ImageSourceSummary | null;
  resolution?: { width: number; height: number };
  isStarred?: boolean;
  origin?: "generated" | "uploaded" | "bookImages" | "bookOriginal";
  /**
   * True for a book slot the host reported as EMPTY (in Bloom, an image
   * placeholder). Such a record is NOT an image: it carries a placeholder
   * graphic purely so the strip can show that the slot exists. Nothing may
   * offer it as something to edit, reference, copy or download, and it is not
   * draggable — there is nothing there to drag.
   */
  isEmptyBookSlot?: boolean;
  /**
   * Where this book slot sits, as the host names it — e.g. "Page 2",
   * "Page 2 - Image 2", "Front Cover". Several slots can look identical (every
   * empty one shows the same graphic), so this is the only thing that tells the
   * user which slot is which.
   */
  pageLabel?: string | null;
  /**
   * Credits of this image's IP source: supplied by the host for book images,
   * and copied from the edit target when a result is created by editing it.
   * Absent/null = no known credits. A result that is not derived from a
   * credited image (text-to-image, reference-only generation, in-editor
   * upload) must NOT inherit credits from anywhere — never fabricate.
   */
  credits?: ImageCredits | null;
  /**
   * The resolution the host says this image's page slot wants, with a memo
   * explaining how it got the number (see IBloomHostBookImage.suggestedTarget).
   * Carried on book images and their pre-edit snapshots only: it describes a
   * book slot, so a generated result has none and Improve Quality then offers
   * no "Auto" option.
   */
  suggestedTarget?: { width: number; height: number; memo?: string | null } | null;
  /**
   * MIME type of the bytes this image arrived as ("image/jpeg"), shown as the
   * info panel's Format row. Absent when the format was never determined.
   */
  sourceMime?: string | null;
  /**
   * What the slot showed when this result of a run without the window was made from it
   * (IBloomHostBookImage.fingerprint). The host puts such a result into the book later, and can
   * then tell whether somebody has changed the picture since.
   */
  sourceFingerprint?: string;
}

/** @deprecated Use ImageRecordData. */
export type ImageEntry = ImageRecordData;

export type ImageRecord = ImageRecordData;

/**
 * Per-image history metadata persisted alongside the image bytes as a
 * `history/<id>.json` sidecar (Bloom-host path). It is everything in an
 * {@link ImageRecordData} except the image bytes themselves — those live in
 * the sibling `history/<id>.png` and are referenced by URL at runtime. The
 * folder is the source of truth: the host enumerates it and supplies each
 * image with its parsed sidecar (see `IBloomHostHistoryImage`).
 */
export type HistoryImageSidecar = Omit<ImageRecordData, "imageData">;

/** @deprecated Use ImageRecord. */
export type HistoryItem = ImageRecord;

export type ViewMode = "single" | "compare";

export interface AppState {
  targetImageId: string | null; // Image chosen in the "Image to Edit" panel
  referenceImageIds: string[]; // Additional reference images ("like this")
  rightPanelImageId: string | null; // The "Result" or preview
  history: ImageRecord[];
  isProcessing: boolean;
  isAuthenticated: boolean; // True when an OpenRouter API key is available
  error: ReactNode | null; // Error message to display to user
}

export interface GenerationProgressState {
  startedAt: number;
  estimatedDurationMs: number;
  /**
   * Optional phase indicator for tools that run more than a single image fetch
   * (e.g. break-comic: redraw sheet → transcribe captions → split). Only set
   * when there is more than one phase; the loading overlay shows it as
   * "Phase {phaseIndex}/{phaseCount}: {phaseLabel}".
   */
  phaseLabel?: string;
  phaseIndex?: number;
  phaseCount?: number;
}

export interface GenerationTimingState {
  lastDurationMs: number | null;
  promptDurationsByKey: Record<string, number>;
  toolDurationsByKey: Record<string, number>;
}

/** Progress of an in-flight batch run (PLAN-batch-processing.md WP4/WP5/WP7).
 *  Cleared once the run finishes; `AppState.isProcessing` (not this) gates
 *  re-entrancy. Up to `BATCH_CONCURRENCY` (lib/batchPool.ts) images can be
 *  in flight at once, hence `currentIncomingIds` being plural. */
export interface BatchRunState {
  total: number;
  completed: number;
  failedIncomingIds: string[];
  currentIncomingIds: string[];
}

export type ThumbnailStripId = "history" | "characters" | "starred" | "reference" | "bookImages";

export interface ThumbnailStripsSnapshot {
  activeStripId: ThumbnailStripId;
  pinnedStripIds: ThumbnailStripId[];
  itemIdsByStrip: Record<ThumbnailStripId, string[]>;
}

export type ImageSlotActionKey = "upload" | "paste" | "copy" | "download" | "remove";

export interface AuthState {
  apiKey: string | null;
  authMethod: "oauth" | "manual" | null;
}

export interface PersistedAppState {
  targetImageId: string | null;
  referenceImageIds: string[];
  rightPanelImageId: string | null;
  history: ImageRecord[];
}

export interface PersistedImageToolsState {
  version: number;
  appState: PersistedAppState;
  replacementImageIdByIncomingId?: Record<string, string | null>;
  paramsByTool: ToolParamsById;
  activeToolId: string | null;
  /** toolId -> chosen model id (per-tool model selection). */
  modelByTool?: Record<string, string>;
  /** toolId -> reasoning-level override for that tool's selected model. */
  reasoningByTool?: Record<string, ModelReasoningLevel>;
  /** toolId -> quality override for that tool's selected model (GPT Image 2.5 only). */
  qualityByTool?: Record<string, ModelImageQuality>;
  /**
   * Last-measured cost + duration keyed by
   * `${toolId}|${modelId}|${reasoningLevel}|${sizeToken}`, shown in the per-tool
   * model indicator's tooltip and reused as the price/time estimate going forward.
   */
  measuredStatsByKey?: Record<string, MeasuredStats>;
  generationTiming?: GenerationTimingState;
  auth: AuthState;
  /** When true, the persisted history array is ordered newest -> oldest. */
  historyNewestFirst?: boolean;
  selectedArtStyleId?: string | null;
  thumbnailStrips?: ThumbnailStripsSnapshot;
}

export interface HistoryManifest {
  version: number;
  appState: PersistedAppState;
  thumbnailStrips?: ThumbnailStripsSnapshot;
}

/**
 * A history image whose bytes a `save` has put somewhere the browser can fetch
 * them from. The workspace uses it to replace the record's inline base64
 * (`imageData`, still the value that was saved) with `url`, so a long session
 * does not keep every generated image in memory twice over.
 */
export interface SavedImageLocation {
  id: string;
  /** The data URL that was written; the swap only happens if the record still holds it. */
  imageData: string;
  url: string;
}

export interface PersistenceSaveResult {
  savedImageLocations?: SavedImageLocation[];
}

export interface ImageToolsStatePersistence {
  load: () => Promise<PersistedImageToolsState | null>;
  save: (state: PersistedImageToolsState) => Promise<PersistenceSaveResult | void>;
  clear: () => Promise<void>;
}
