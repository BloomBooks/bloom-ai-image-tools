import type { ModelImageQuality, ModelReasoningLevel } from "../types";
import { AUTO_ASPECT_RATIO, getOpenAIOrientation } from "../lib/aspectRatios";
import { canUseLocalDummyModelWithoutApiKey, LOCAL_DUMMY_MODEL_ID } from "../lib/localModels";
import {
  getMaxImageSizeForModel,
  getMaxInputImagesForModel,
  getModelInfoById,
  getModelNameById,
  getOpenRouterEndpointForModel,
  getRequestModelIds,
  resolveImageSizeRequest,
  resolveImageSizeTierForModel,
} from "../lib/modelsCatalog";
import { sizeTokenToImageSizeTier } from "../lib/imageSizes";
import { getImageDimensions } from "../lib/imageUtils";
import { layoutDummyText, pickDummyTextColor } from "../lib/dummyImageText";

/**
 * Detects OpenRouter errors that mean "this particular model key cannot serve
 * the request" — a retired/renamed key, or one whose endpoints don't offer the
 * requested output modality. These are the cases where failing over to the next
 * candidate model id is the right move (unlike credits/rate-limit/no-image,
 * which are not model-identity problems and must not switch models).
 *
 * We try candidate ids ONE PER REQUEST rather than handing OpenRouter a `models`
 * array, because OpenRouter rejects the whole array with a 400 if any id in it
 * is unrecognized. That makes the array useless for the case we care about most
 * — a not-yet-published successor key — but a standalone follow-up request to
 * the successor works fine once it goes live.
 */
function isModelUnavailableError(
  status: number,
  detailMessage: string | null | undefined,
): boolean {
  const msg = (detailMessage || "").toLowerCase();
  // 404 "No endpoints found that support the requested output modalities: ..."
  if (status === 404 && (msg.includes("no endpoints") || msg.includes("modalit"))) {
    return true;
  }
  // "<id> is not a valid model ID" — unknown/retired key (usually 400 or 404).
  return msg.includes("not a valid model");
}

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_KEYS_URL = "https://openrouter.ai/settings/keys";

export type OpenRouterApiErrorReason = "insufficient-credits" | "rate-limited";

export class OpenRouterApiError extends Error {
  status: number;
  reason?: OpenRouterApiErrorReason;
  detailMessage?: string;
  infoUrl?: string;

  constructor(
    message: string,
    options: {
      status: number;
      reason?: OpenRouterApiErrorReason;
      detailMessage?: string;
      infoUrl?: string;
    },
  ) {
    super(message);
    this.name = "OpenRouterApiError";
    this.status = options.status;
    this.reason = options.reason;
    this.detailMessage = options.detailMessage;
    this.infoUrl = options.infoUrl;
    Object.setPrototypeOf(this, OpenRouterApiError.prototype);
  }
}
// Pick an image-generation-capable model; override with env OPENROUTER_IMAGE_MODEL if needed.
// Note: google/gemini-3.1-flash-lite-preview (aka "Nano Banana") supports image output,
// whereas google/gemini-2.5-flash only supports text output.
const DEFAULT_IMAGE_MODEL = (
  (typeof import.meta !== "undefined" && (import.meta as any).env?.OPENROUTER_IMAGE_MODEL) ||
  (typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_OPENROUTER_IMAGE_MODEL) ||
  process.env.OPENROUTER_IMAGE_MODEL ||
  process.env.VITE_OPENROUTER_IMAGE_MODEL ||
  "google/gemini-3.1-flash-lite-preview"
).trim();

const DEFAULT_TEXT_MODEL = "~google/gemini-flash-latest";

export interface EditImageResult {
  imageData: string; // Data URL for the FIRST returned image (back-compat)
  /**
   * ALL images the model returned, in order, as data URLs. Usually length 1,
   * but interleaved image models can emit several in one response — e.g. one
   * image per comic panel instead of a single grid.
   * `imageData` is `images[0]`.
   */
  images: string[];
  duration: number;
  model: string; // Model ID used (from API response)
  cost: number; // Cost in dollars (from API response usage.cost)
  /** The response's whole `usage` block (token counts, cost), for comparing against estimates. */
  usage?: Record<string, unknown> | null;
  /** The model's text-channel response, if any (e.g. structured JSON alongside the image). */
  text?: string;
}

export interface GenerateTextResult {
  text: string;
  duration: number;
  model: string;
  cost: number;
}

export interface ImageConfig {
  /** Explicit aspect ratio, for example "1:1" or "16:9". */
  aspectRatio?: string;
  /** Size: "512k", "1k", "2k", "4k" */
  size?: string;
  /**
   * The exact pixel size the caller wants: the Upscale tool's selector, or the
   * size of the book slot the image is going into. A model whose catalog entry
   * declares `sizeParameter: "size"` is asked for these dimensions directly
   * (snapped to what it accepts); a model that takes only the coarse tier
   * tokens above never sees them, and the local dummy model reproduces them
   * exactly, which is what makes the selector testable without spending.
   */
  targetDimensions?: { width: number; height: number };
}

export interface EditImageOptions {
  signal?: AbortSignal;
  imageConfig?: ImageConfig;
  reasoningLevel?: ModelReasoningLevel;
  /**
   * The `quality` to send on the images API, for the models whose catalog
   * entry lists qualityLevels (GPT Image 2.5). Null or absent sends none, and
   * the model uses its own default. The chat path ignores it: no chat-served
   * model takes a quality parameter.
   */
  quality?: ModelImageQuality | null;
  /**
   * The `output_format` to send on the images API. "gif" asks a model whose
   * catalog entry sets makesAnimatedGif for an animated GIF. Absent sends
   * none. The chat path ignores it.
   */
  outputFormat?: "gif";
  /**
   * Optional human-facing names aligned by index with `base64Images`. When a
   * name is present, a short text part is inserted right before that image so
   * the model can associate the picture with the name the prompt refers to
   * (e.g. a character called "Maria"). Use null/"" for unlabeled images.
   */
  imageLabels?: (string | null | undefined)[];
  /**
   * How many of the leading `base64Images` are the images being edited, the
   * rest being references. The images API has nowhere to put a label beside a
   * picture the way chat/completions does, so this is what lets the prompt name
   * each input by number and purpose (see buildInputImageRoster).
   */
  editImageCount?: number;
  /**
   * The page label of the book image slot this run is for ("Page 1 - Image 3").
   * Only the Local Dummy model reads it, to draw the label on the image it
   * makes up, so a page of dummy results says which slot each one belongs to.
   * Absent in standalone mode and whenever there is no target slot; the dummy
   * then falls back to drawing the prompt.
   */
  targetSlotPageLabel?: string | null;
  /**
   * Called right before every request that OpenRouter can charge for: the first, each one sent
   * again after an answer without a picture, and each one to a fallback model. A throw stops
   * the call, and becomes its error.
   */
  beforeRequest?: () => void;
  /** Told about every OpenRouter response this call receives (see OpenRouterResponseRecord). */
  onResponse?: (record: OpenRouterResponseRecord) => void;
}

export interface GenerateTextOptions {
  signal?: AbortSignal;
  modelId?: string;
  /** Told about every OpenRouter response this call receives (see OpenRouterResponseRecord). */
  onResponse?: (record: OpenRouterResponseRecord) => void;
}

/**
 * One OpenRouter HTTP response as a caller can account for it: which model it
 * asked for, how it went, what it cost (`usage.cost`) and how many images it
 * carried. A call can make several requests (retries, fallback models), and
 * each gets its own record, failed ones included. The model-eval hook
 * (`__bloomModelEvalRun` in lib/modelEvalRun.ts) uses it to
 * charge each request to the run that made it while several runs are in
 * flight.
 */
export interface OpenRouterResponseRecord {
  url: string;
  model: string;
  status: number;
  usage: Record<string, unknown> | null;
  imageCount: number;
  /** The JSON body sent, with each image's data replaced by summarizeRequestBody. */
  request: unknown;
}

/**
 * A request body as it can be kept and shown: the same JSON, with every data
 * URL (an image sent inline) replaced by a short description of it, so the
 * record holds the prompt and settings and not megabytes of pictures.
 */
export const summarizeRequestBody = (body: unknown): unknown => {
  if (typeof body === "string")
    return body.startsWith("data:")
      ? `<${body.slice(5, body.indexOf(";") > 0 ? body.indexOf(";") : 30)} image, ${Math.round((body.length * 3) / 4 / 1024)} KB>`
      : body;
  if (Array.isArray(body)) return body.map(summarizeRequestBody);
  if (body && typeof body === "object")
    return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, summarizeRequestBody(v)]));
  return body;
};

const countResponseImages = (data: any): number => {
  if (Array.isArray(data?.data)) return data.data.length;
  const choices = Array.isArray(data?.choices) ? data.choices : [];
  return choices.reduce(
    (sum: number, choice: any) =>
      sum + (Array.isArray(choice?.message?.images) ? choice.message.images.length : 0),
    0,
  );
};

// An observer that throws must not change what the call does.
const reportResponse = (
  onResponse: ((record: OpenRouterResponseRecord) => void) | undefined,
  url: string,
  model: string,
  status: number,
  data: any,
  /** The request body as sent, before JSON.stringify. */
  sentBody: unknown,
) => {
  if (!onResponse) return;
  try {
    onResponse({
      url,
      model,
      status,
      usage: (data?.usage as Record<string, unknown>) ?? null,
      imageCount: countResponseImages(data),
      request: summarizeRequestBody(sentBody),
    });
  } catch (error) {
    console.warn("[openRouter] onResponse observer failed", error);
  }
};

export interface OpenRouterCredits {
  totalCredits: number;
  totalUsage: number;
  remainingCredits: number;
}

export interface FetchOpenRouterCreditsOptions {
  signal?: AbortSignal;
}

function normalizeErrorString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed || undefined;
}

function getOpenRouterErrorDetail(data: any): string | undefined {
  return (
    normalizeErrorString(data?.error?.metadata?.raw) ||
    normalizeErrorString(data?.error?.message) ||
    normalizeErrorString(data?.message)
  );
}

/**
 * OpenRouter's raw 429 message ("...is temporarily rate-limited upstream.
 * Please retry shortly, or add your own key...") is confusing for end users.
 * Rewrite it into something approachable that names the model in plain terms.
 */
function buildRateLimitMessage(modelId: string): string {
  const friendlyName = getModelNameById(modelId) || modelId;
  return `Apparently, the AI server running ${friendlyName} is too busy at the moment, and they would like us to try again later. You could wait and retry, or use a different model.`;
}

function dataUrlToParts(dataUrl: string): { base64: string; mimeType: string } {
  const match = dataUrl.match(/^data:(.*?);base64,(.*)$/);
  if (!match) {
    throw new Error("Invalid image data URL");
  }

  return {
    mimeType: match[1] || "image/png",
    base64: match[2],
  };
}

const extractTextContent = (messageContent: unknown): string => {
  if (typeof messageContent === "string") {
    return messageContent.trim();
  }

  if (!Array.isArray(messageContent)) {
    return "";
  }

  return messageContent
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (part?.type === "text" && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("\n")
    .trim();
};

const stripMarkdownCodeFence = (text: string): string => {
  const trimmed = text.trim();
  const match = trimmed.match(/^```[\w-]*\s*\r?\n([\s\S]*?)\r?\n```$/);

  if (!match) {
    return trimmed;
  }

  return match[1].trim();
};

/**
 * Maps an explicit aspect ratio to Gemini's aspect_ratio format.
 */
function mapAspectRatioToGeminiAspectRatio(aspectRatio?: string): string | null {
  const value = aspectRatio?.trim() || "1:1";
  // "auto" leaves the shape to the model: the request names none.
  return value === AUTO_ASPECT_RATIO ? null : value;
}

/**
 * Maps an aspect ratio to OpenAI size format.
 * GPT image models support: "1024x1024", "1536x1024" (landscape), "1024x1536" (portrait)
 */
function mapAspectRatioToOpenAISize(aspectRatio?: string): string {
  switch (getOpenAIOrientation(aspectRatio)) {
    case "portrait":
      return "1024x1536";
    case "landscape":
      return "1536x1024";
    case "square":
    default:
      return "1024x1024";
  }
}

const getNow = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

const resolveLocalDummyDimensions = (aspectRatio?: string) => {
  const match = aspectRatio?.trim().match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  if (!match) {
    return { width: 1024, height: 1024 };
  }

  const widthRatio = Number(match[1]);
  const heightRatio = Number(match[2]);
  if (!Number.isFinite(widthRatio) || !Number.isFinite(heightRatio) || heightRatio <= 0) {
    return { width: 1024, height: 1024 };
  }

  const ratio = widthRatio / heightRatio;
  if (ratio >= 1) {
    return {
      width: 1280,
      height: Math.max(720, Math.round(1280 / ratio)),
    };
  }

  return {
    width: Math.max(720, Math.round(1280 * ratio)),
    height: 1280,
  };
};

type DummyFigurePalette = {
  skin: string;
  shirt: string;
  accent: string;
  bottoms: string;
  hair: string;
};

const drawDummyFigure = (
  context: CanvasRenderingContext2D,
  centerX: number,
  baselineY: number,
  scale: number,
  palette: DummyFigurePalette,
) => {
  const headRadius = 34 * scale;
  const headY = baselineY - 168 * scale;
  const torsoTop = headY + 42 * scale;
  const torsoBottom = baselineY - 66 * scale;
  const shoulderWidth = 54 * scale;
  const hipWidth = 38 * scale;

  context.save();
  context.lineJoin = "round";
  context.lineCap = "round";
  context.strokeStyle = "#332117";
  context.lineWidth = 6 * scale;

  context.fillStyle = palette.skin;
  context.beginPath();
  context.arc(centerX, headY, headRadius, 0, Math.PI * 2);
  context.fill();
  context.stroke();

  context.fillStyle = palette.hair;
  context.beginPath();
  context.arc(centerX, headY - 5 * scale, headRadius * 0.98, Math.PI, Math.PI * 2);
  context.lineTo(centerX + headRadius * 0.88, headY);
  context.quadraticCurveTo(centerX, headY - headRadius * 1.2, centerX - headRadius * 0.88, headY);
  context.closePath();
  context.fill();

  context.fillStyle = palette.accent;
  context.beginPath();
  context.arc(centerX - 12 * scale, headY + 4 * scale, 5 * scale, 0, Math.PI * 2);
  context.arc(centerX + 12 * scale, headY + 4 * scale, 5 * scale, 0, Math.PI * 2);
  context.fill();

  context.strokeStyle = "#59392a";
  context.lineWidth = 3 * scale;
  context.beginPath();
  context.arc(centerX - 12 * scale, headY + 4 * scale, 6 * scale, 0, Math.PI * 2);
  context.arc(centerX + 12 * scale, headY + 4 * scale, 6 * scale, 0, Math.PI * 2);
  context.stroke();

  context.beginPath();
  context.arc(centerX - 6 * scale, headY + 14 * scale, 3 * scale, 0, Math.PI * 2);
  context.arc(centerX + 6 * scale, headY + 14 * scale, 3 * scale, 0, Math.PI * 2);
  context.stroke();

  context.beginPath();
  context.moveTo(centerX - 14 * scale, headY + 24 * scale);
  context.quadraticCurveTo(centerX, headY + 34 * scale, centerX + 14 * scale, headY + 24 * scale);
  context.stroke();

  context.fillStyle = palette.shirt;
  context.strokeStyle = "#332117";
  context.lineWidth = 5 * scale;
  context.beginPath();
  context.moveTo(centerX - shoulderWidth, torsoTop);
  context.lineTo(centerX + shoulderWidth, torsoTop);
  context.lineTo(centerX + hipWidth, torsoBottom);
  context.lineTo(centerX - hipWidth, torsoBottom);
  context.closePath();
  context.fill();
  context.stroke();

  context.fillStyle = palette.accent;
  context.beginPath();
  context.moveTo(centerX - 10 * scale, torsoTop);
  context.lineTo(centerX + 10 * scale, torsoTop);
  context.lineTo(centerX, torsoTop + 18 * scale);
  context.closePath();
  context.fill();

  context.strokeStyle = palette.skin;
  context.lineWidth = 10 * scale;
  context.beginPath();
  context.moveTo(centerX - shoulderWidth + 4 * scale, torsoTop + 18 * scale);
  context.lineTo(centerX - 64 * scale, torsoTop + 70 * scale);
  context.moveTo(centerX + shoulderWidth - 4 * scale, torsoTop + 18 * scale);
  context.lineTo(centerX + 64 * scale, torsoTop + 70 * scale);
  context.stroke();

  context.strokeStyle = "#59392a";
  context.lineWidth = 4 * scale;
  context.beginPath();
  context.moveTo(centerX - shoulderWidth + 4 * scale, torsoTop + 18 * scale);
  context.lineTo(centerX - 64 * scale, torsoTop + 70 * scale);
  context.moveTo(centerX + shoulderWidth - 4 * scale, torsoTop + 18 * scale);
  context.lineTo(centerX + 64 * scale, torsoTop + 70 * scale);
  context.stroke();

  context.fillStyle = palette.bottoms;
  context.strokeStyle = "#332117";
  context.lineWidth = 5 * scale;
  context.fillRect(centerX - 34 * scale, torsoBottom - 2 * scale, 68 * scale, 38 * scale);
  context.strokeRect(centerX - 34 * scale, torsoBottom - 2 * scale, 68 * scale, 38 * scale);

  context.strokeStyle = palette.skin;
  context.lineWidth = 10 * scale;
  context.beginPath();
  context.moveTo(centerX - 18 * scale, torsoBottom + 36 * scale);
  context.lineTo(centerX - 26 * scale, baselineY);
  context.moveTo(centerX + 18 * scale, torsoBottom + 36 * scale);
  context.lineTo(centerX + 26 * scale, baselineY);
  context.stroke();

  context.strokeStyle = "#59392a";
  context.lineWidth = 4 * scale;
  context.beginPath();
  context.moveTo(centerX - 18 * scale, torsoBottom + 36 * scale);
  context.lineTo(centerX - 26 * scale, baselineY);
  context.moveTo(centerX + 18 * scale, torsoBottom + 36 * scale);
  context.lineTo(centerX + 26 * scale, baselineY);
  context.stroke();

  context.strokeStyle = "#5c3d2e";
  context.lineWidth = 6 * scale;
  context.beginPath();
  context.moveTo(centerX - 38 * scale, baselineY + 6 * scale);
  context.lineTo(centerX - 16 * scale, baselineY + 6 * scale);
  context.moveTo(centerX + 16 * scale, baselineY + 6 * scale);
  context.lineTo(centerX + 38 * scale, baselineY + 6 * scale);
  context.stroke();
  context.restore();
};

const loadImageElement = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Local dummy model could not load the source image."));
    image.src = src;
  });

// Counts calls into the dummy generator so `window.__bloomDummyFailOnCallNumber`
// (see below) can target a specific one, e.g. the 2nd of a 3-image batch.
let dummyImageCallCount = 0;

/**
 * The Local Dummy model always takes at least this long, so batch concurrency
 * (multiple spinners) and progress UI are observable by eye instead of
 * resolving instantly. `window.__bloomDummyDelayMs` overrides it absolutely,
 * including down to 0 for tests that want the dummy at full speed.
 */
const DEFAULT_DUMMY_DELAY_MS = 1000;

/**
 * Test-only hooks for the Local Dummy model, read from `window` so a Playwright
 * spec can force a specific dummy call to fail or rate-limit, or to run slowly
 * (e.g. to exercise batch-run failure isolation or to give a cancel click time
 * to land). `canUseLocalDummyModelWithoutApiKey` already restricts the dummy
 * model itself to localhost, so these hooks are unreachable in production
 * regardless.
 *
 * - `window.__bloomDummyFailOnCallNumber`: 1-indexed call number (across all
 *   dummy-model calls since page load) that should throw instead of returning
 *   an image.
 * - `window.__bloomDummyRateLimitOnCallNumbers`: 1-indexed call numbers that
 *   should throw an `OpenRouterApiError` with `reason: "rate-limited"`
 *   instead of returning an image, so a spec can exercise the batch runner's
 *   429 backoff + concurrency-drop path (lib/batchPool.ts) without a real
 *   OpenRouter rate limit.
 * - `window.__bloomDummyDelayMs`: delay (ms) applied before every dummy call.
 *   Defaults to `DEFAULT_DUMMY_DELAY_MS`; set to 0 for instant dummy calls.
 *
 * The model-eval hook `window.__bloomModelEvalRun`, which runs a tool without
 * the UI on any model, the Local Dummy included, is installed under the rule
 * that offers the Local Dummy and documented at ModelEvalRunRequest in lib/modelEvalRun.ts.
 */
declare global {
  interface Window {
    __bloomDummyFailOnCallNumber?: number;
    __bloomDummyRateLimitOnCallNumbers?: number[];
    __bloomDummyDelayMs?: number;
    /** Read-only for tests: the text the last dummy image drew, or null when it
     * drew none (the labelless stick person). */
    __bloomDummyLastText?: string | null;
  }
}

const applyDummyImageTestHooks = async (signal?: AbortSignal): Promise<void> => {
  if (typeof window === "undefined") {
    return;
  }

  // Capture THIS call's own number into a local before awaiting anything.
  // Batch runs (PLAN-batch-processing.md WP7) can have several dummy calls in
  // flight at once; re-reading the shared `dummyImageCallCount` after the
  // delay below would race against other concurrent calls incrementing it
  // further in the meantime, making every call see whatever the count had
  // advanced to rather than its own.
  dummyImageCallCount += 1;
  const callNumber = dummyImageCallCount;

  const delayMs =
    typeof window.__bloomDummyDelayMs === "number"
      ? window.__bloomDummyDelayMs
      : DEFAULT_DUMMY_DELAY_MS;
  if (delayMs > 0) {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Generation cancelled.", "AbortError"));
        return;
      }
      const timeoutId = setTimeout(resolve, delayMs);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timeoutId);
          reject(new DOMException("Generation cancelled.", "AbortError"));
        },
        { once: true },
      );
    });
  }

  if (window.__bloomDummyFailOnCallNumber === callNumber) {
    throw new Error(`Local Dummy model forced failure for e2e test (call #${callNumber}).`);
  }

  if (window.__bloomDummyRateLimitOnCallNumbers?.includes(callNumber)) {
    throw new OpenRouterApiError(buildRateLimitMessage(LOCAL_DUMMY_MODEL_ID), {
      status: 429,
      reason: "rate-limited",
    });
  }
};

/** Margin around the text, as a fraction of the shorter image side. */
const DUMMY_TEXT_MARGIN_FRACTION = 0.06;

/**
 * Draws `text` across the given box, as large as it will fit (wrapping onto as
 * many lines as it takes), in a color picked at random from the dark, saturated
 * range that stays legible on the white dummy background. This is what makes
 * two dummy results tell apart. Does nothing when the text is empty or the box
 * is too small for any text.
 */
const drawDummyText = (
  context: CanvasRenderingContext2D,
  text: string,
  boxLeft: number,
  boxTop: number,
  boxWidth: number,
  boxHeight: number,
) => {
  const margin = Math.round(Math.min(boxWidth, boxHeight) * DUMMY_TEXT_MARGIN_FRACTION);
  const availableWidth = boxWidth - margin * 2;
  const availableHeight = boxHeight - margin * 2;

  const fontFor = (fontSize: number) => `bold ${fontSize}px sans-serif`;
  const layout = layoutDummyText(text, availableWidth, availableHeight, (candidate, fontSize) => {
    context.font = fontFor(fontSize);
    return context.measureText(candidate).width;
  });
  if (!layout) {
    return;
  }

  context.save();
  context.font = fontFor(layout.fontSize);
  context.fillStyle = pickDummyTextColor();
  context.textAlign = "center";
  context.textBaseline = "middle";

  const centerX = boxLeft + boxWidth / 2;
  const blockHeight = layout.lines.length * layout.lineHeight;
  const firstLineCenterY = boxTop + boxHeight / 2 - blockHeight / 2 + layout.lineHeight / 2;
  layout.lines.forEach((line, index) => {
    context.fillText(line, centerX, firstLineCenterY + index * layout.lineHeight);
  });
  context.restore();
};

// Produces a no-network result image for local UI testing.
// When a source image is supplied (i.e. an edit tool with a target), the result
// is derived from that image — tinted with a "DUMMY EDIT" banner — so the output
// A random saturated color, distinct per call, so labelless dummy results do
// not all look identical.
const randomDummyColor = (): string => `hsl(${Math.floor(Math.random() * 360)}, 70%, 45%)`;

// A literal stick person — circle head, line body/arms/legs — each part in its
// own random color. Drawn centered, sized to the canvas.
const drawDummyStickPerson = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
): void => {
  const cx = width / 2;
  const unit = Math.min(width, height) / 8;
  const headRadius = unit * 0.8;
  const headCenterY = height / 2 - unit * 2;
  context.lineWidth = Math.max(3, Math.round(unit * 0.18));
  context.lineCap = "round";

  context.strokeStyle = randomDummyColor();
  context.beginPath();
  context.arc(cx, headCenterY, headRadius, 0, Math.PI * 2);
  context.stroke();

  const neckY = headCenterY + headRadius;
  const hipY = neckY + unit * 2.4;
  context.strokeStyle = randomDummyColor();
  context.beginPath();
  context.moveTo(cx, neckY);
  context.lineTo(cx, hipY);
  context.stroke();

  context.strokeStyle = randomDummyColor();
  context.beginPath();
  context.moveTo(cx - unit * 1.4, neckY + unit * 1.4);
  context.lineTo(cx, neckY + unit * 0.5);
  context.lineTo(cx + unit * 1.4, neckY + unit * 1.4);
  context.stroke();

  context.strokeStyle = randomDummyColor();
  context.beginPath();
  context.moveTo(cx - unit * 1.1, hipY + unit * 2);
  context.lineTo(cx, hipY);
  context.lineTo(cx + unit * 1.1, hipY + unit * 2);
  context.stroke();
};

// is visibly a transformation of the image being edited (handy for exercising
// the Replace buttons without spending an API call). With no source it draws
// the generic three-figure cast sheet when there is a label to say which book
// image the result is for, and a single stick person in random colors when
// there is not (a prompt is the wrong thing to paint: a composed generation
// prompt is paragraphs long and would fill the whole picture with text).
// `textToDraw` is painted over the top (see drawDummyText), so each result
// says which book image it is for instead of every dummy image looking the
// same. Color is the one thing here that is not deterministic.
const createLocalDummyImage = async (
  textToDraw: string | null,
  aspectRatio?: string,
  sourceImage?: string,
  targetDimensions?: { width: number; height: number },
): Promise<string> => {
  if (typeof document === "undefined") {
    throw new Error("Local dummy model requires a browser environment.");
  }

  if (sourceImage) {
    const image = await loadImageElement(sourceImage);
    // A requested size (the Upscale tool) is honored exactly — that is the
    // whole point of the dummy for that tool. Otherwise the result keeps the
    // source's size, as every other tool expects.
    const outputWidth = targetDimensions?.width || image.naturalWidth || 1024;
    const outputHeight = targetDimensions?.height || image.naturalHeight || 1024;
    const canvas = document.createElement("canvas");
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Canvas context unavailable for local dummy model.");
    }

    context.drawImage(image, 0, 0, outputWidth, outputHeight);
    // Obvious, deterministic tint so the result clearly differs from the source.
    context.fillStyle = "rgba(11, 35, 38, 0.35)";
    context.fillRect(0, 0, outputWidth, outputHeight);

    // Accent banner with a label, so it reads as a deliberate (fake) edit. With
    // a requested size the banner names it, so a test can read the size the
    // dummy was asked for off the image itself.
    const bannerHeight = Math.max(48, Math.round(outputHeight * 0.12));
    const bannerText = targetDimensions
      ? `DUMMY EDIT (no AI) ${outputWidth} x ${outputHeight}`
      : "DUMMY EDIT (no AI)";
    context.fillStyle = "rgba(11, 35, 38, 0.82)";
    context.fillRect(0, outputHeight - bannerHeight, outputWidth, bannerHeight);
    context.fillStyle = "#ffffff";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `${Math.round(bannerHeight * 0.42)}px sans-serif`;
    context.fillText(bannerText, outputWidth / 2, outputHeight - bannerHeight / 2);

    // Keep the text clear of the banner, so both stay readable.
    if (textToDraw) {
      drawDummyText(context, textToDraw, 0, 0, outputWidth, outputHeight - bannerHeight);
    }

    return canvas.toDataURL("image/png");
  }

  const { width, height } = targetDimensions ?? resolveLocalDummyDimensions(aspectRatio);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Canvas context unavailable for local dummy model.");
  }

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);

  // No label to show (standalone mode, or a generation with no target slot):
  // a stick person in random colors keeps results distinct without painting a
  // paragraphs-long generation prompt across the picture.
  if (!textToDraw) {
    drawDummyStickPerson(context, width, height);
    return canvas.toDataURL("image/png");
  }

  const baselineY = Math.round(height * 0.8);
  const figureScale = Math.min(width / 1280, height / 960);

  context.strokeStyle = "#d7d7d7";
  context.lineWidth = Math.max(2, Math.round(2 * figureScale));
  context.lineCap = "round";
  context.beginPath();
  context.moveTo(width * 0.18, baselineY + 8 * figureScale);
  context.lineTo(width * 0.82, baselineY + 8 * figureScale);
  context.stroke();

  drawDummyFigure(context, width * 0.28, baselineY, figureScale * 1.08, {
    skin: "#8d5a3b",
    shirt: "#e6b80f",
    accent: "#b33b2d",
    bottoms: "#7e5637",
    hair: "#3c2415",
  });
  drawDummyFigure(context, width * 0.5, baselineY + 8 * figureScale, figureScale * 0.88, {
    skin: "#9b6643",
    shirt: "#e8b0c0",
    accent: "#b55d7d",
    bottoms: "#d88aa0",
    hair: "#3c2415",
  });
  drawDummyFigure(context, width * 0.72, baselineY + 4 * figureScale, figureScale, {
    skin: "#8c5738",
    shirt: "#8e5bc7",
    accent: "#6b3fa8",
    bottoms: "#63baa8",
    hair: "#3c2415",
  });

  drawDummyText(context, textToDraw, 0, 0, width, height);

  return canvas.toDataURL("image/png");
};

/**
 * `.catch` handler for response-body reads: rethrow a cancellation so it
 * propagates, but treat any other read failure as an empty body (the callers
 * tolerate that and surface a clearer downstream error).
 */
const rethrowIfAbort = (error: unknown): string => {
  if ((error as { name?: string } | null)?.name === "AbortError") {
    throw error;
  }
  return "";
};

/**
 * Turns a non-ok OpenRouter response into the right error type. Shared by the
 * images API path, the chat/completions image path and the text path, so all
 * three report credit/rate-limit/other failures the same way.
 */
function throwOpenRouterHttpError(
  status: number,
  statusText: string,
  rawText: string,
  data: any,
  modelId: string,
): never {
  const detailMessage = getOpenRouterErrorDetail(data);

  if (status === 402 && detailMessage) {
    throw new OpenRouterApiError(detailMessage, {
      status,
      reason: "insufficient-credits",
      detailMessage,
      infoUrl: OPENROUTER_KEYS_URL,
    });
  }

  if (status === 429) {
    throw new OpenRouterApiError(buildRateLimitMessage(modelId), {
      status,
      reason: "rate-limited",
      detailMessage,
    });
  }

  const message = detailMessage || rawText || statusText || "";
  const preview = message.length > 500 ? `${message.slice(0, 500)}…` : message;
  throw new OpenRouterApiError(`OpenRouter request failed: ${status} ${preview}`, {
    status,
    detailMessage,
  });
}

/** What to tell the person when a run has more input images than its model takes; else null. */
export const describeTooManyInputImages = (
  modelId: string,
  imageCount: number,
  editImageCount = 0,
): string | null => {
  const maximum = getMaxInputImagesForModel(modelId);
  if (maximum === null || imageCount <= maximum) return null;
  const editCount = Math.min(editImageCount, imageCount);
  const counted =
    editCount > 0
      ? `${imageCount} (the image being edited plus ${imageCount - editCount} references)`
      : `${imageCount}`;
  return (
    `${getModelNameById(modelId) || modelId} takes at most ${maximum} input images ` +
    `in one request, and this run has ${counted}. Remove some reference images and try again.`
  );
};

/**
 * A numbered roster of the input images, to go at the top of the prompt on
 * both endpoints. Tool prompts refer to it ("the numbered input images listed
 * above"), so it is emitted whenever there is at least one input image, even a
 * lone unlabeled one; only a request with no images gets "".
 *
 * The images API has no room for a label beside a picture (`input_references`
 * is a bare array), so here is the only place a character's name or an image's
 * role reaches the model on that path. The chat path also puts a label in a
 * text part right before each picture, and the roster gives it the numbering
 * and the edit-vs-reference roles as well. OpenAI's image prompting guide asks
 * for exactly this: identify each input by number and purpose, then explain
 * how they combine.
 */
export const buildInputImageRoster = (
  imageCount: number,
  labels: (string | null | undefined)[] = [],
  editImageCount = 0,
): string => {
  if (imageCount < 1) {
    return "";
  }

  const lines = Array.from({ length: imageCount }, (_, index) => {
    const role = index < editImageCount ? "the image to edit" : "a reference image";
    const label = (labels[index] || "").trim();
    return `${index + 1}. ${label ? `${role}, showing "${label}"` : role}`;
  });

  return `Input images, in order:\n${lines.join("\n")}`;
};

// A no-image response (200 with nothing usable in it) is resent this many
// times before the run fails. Shared by both image endpoints.
const MAX_IMAGE_ATTEMPTS = 3;

/**
 * Generates or edits an image through OpenRouter's images API
 * (POST /api/v1/images), for the catalog entries that declare
 * `openRouterEndpoint: "images"`.
 *
 * This is a genuinely different API from chat/completions, not a variant of it:
 * there are no messages, no modalities, and no reasoning — just a prompt, the
 * source images as `input_references`, a normalized `aspect_ratio`, and an
 * optional pixel `size`. The result comes back as base64 in `data[].b64_json`
 * rather than inside a chat message. A dedicated image model is served ONLY
 * here and answers chat/completions with a 404 telling you so.
 *
 * `GET /api/v1/images/models` lists which keys this serves, but its parameter
 * list is not a complete account of what a key accepts: it omits `size`, which
 * the GPT Image 2.5 keys take (see data/models-registry.json5).
 *
 * `prompt` already carries the input-image roster; editImage prepends it for
 * both endpoints.
 */
const editImageViaImagesApi = async (
  images: string[],
  prompt: string,
  key: string,
  modelId: string,
  options: EditImageOptions | undefined,
  startTime: number,
): Promise<EditImageResult> => {
  const { signal, imageConfig } = options ?? {};

  // The images API takes a normalized aspect ratio, not pixel dimensions. Send
  // one only when the model is documented to accept it; anything else becomes
  // "auto" and lets the model follow the source image.
  const requested = imageConfig?.aspectRatio?.trim();
  const supported = getModelInfoById(modelId)?.supportedAspectRatios ?? [];
  const requestedAspectRatio =
    requested && requested !== AUTO_ASPECT_RATIO && supported.includes(requested)
      ? requested
      : "auto";

  // GPT Image 2.5 takes the output size in pixels, which is more exact than an
  // aspect ratio and is the only way to honour a caller's own target (Bloom
  // knows the pixel size of the book slot an image is going into). Three rules,
  // each verified against the live endpoint rather than inferred:
  //   - both edges must be multiples of 16, or it is a 400 ("Width and height
  //     must both be divisible by 16") — hence snapToOpenAiImageSize.
  //   - a `size` beside a concrete `aspect_ratio` is a 400 from OpenRouter
  //     ("size ... conflicts with aspect_ratio ..."), so a request that carries
  //     a size must leave the aspect ratio on "auto".
  //   - it applies to edits as well as generation.
  const sizeRequest = resolveImageSizeRequest(
    modelId,
    sizeTokenToImageSizeTier(imageConfig?.size),
    { desiredPixels: imageConfig?.targetDimensions, aspectRatio: requestedAspectRatio },
  );
  const pixelSize = sizeRequest?.parameter === "size" ? sizeRequest.value : null;
  const aspectRatio = pixelSize ? "auto" : requestedAspectRatio;

  const body: Record<string, any> = {
    // `model` is set per candidate inside the failover loop below.
    prompt,
    n: 1,
    aspect_ratio: aspectRatio,
    ...(pixelSize ? { size: pixelSize } : {}),
    // Only a model whose catalog entry lists qualityLevels ever gets one here
    // (see resolveToolQuality); omitted, the model uses its own default.
    ...(options?.quality ? { quality: options.quality } : {}),
    ...(options?.outputFormat ? { output_format: options.outputFormat } : {}),
  };

  // Source images ride along as reference images. They can be HTTP(S) URLs or
  // base64 data URLs; ours are always data URLs.
  if (images.length > 0) {
    body.input_references = images.map((dataUrl) => {
      const { base64, mimeType } = dataUrlToParts(dataUrl);
      return {
        type: "image_url",
        image_url: { url: `data:${mimeType};base64,${base64}` },
      };
    });
  }

  // The same failover and retry as the chat path: each candidate key (the
  // chosen model, then any catalog `fallbackId`) gets its own requests, and a
  // 200 with no image in it is resent up to MAX_IMAGE_ATTEMPTS times. An
  // unavailable key falls over to the next candidate; any other HTTP error
  // fails the run.
  const candidateModelIds = getRequestModelIds(modelId);
  let lastNoImageDetail = "an empty data array";

  for (let modelIndex = 0; modelIndex < candidateModelIds.length; modelIndex += 1) {
    const modelForRequest = candidateModelIds[modelIndex];
    const hasFallbackModel = modelIndex < candidateModelIds.length - 1;
    const nextModelId = hasFallbackModel ? candidateModelIds[modelIndex + 1] : null;
    body.model = modelForRequest;
    let modelUnavailable = false;

    for (let attempt = 0; attempt < MAX_IMAGE_ATTEMPTS; attempt += 1) {
      console.log("[openRouter] images-API request", {
        endpoint: "/images",
        model: modelForRequest,
        attempt: attempt + 1,
        attemptsPlanned: MAX_IMAGE_ATTEMPTS,
        aspectRatio,
        aspectRatioRequested: requested ?? "(none)",
        size: pixelSize ?? "(omitted — model default)",
        quality: options?.quality ?? "(omitted — model default)",
        inputReferenceCount: images.length,
        promptChars: prompt.length,
        promptPreview: prompt.length > 300 ? `${prompt.slice(0, 300)}…` : prompt,
      });

      options?.beforeRequest?.();
      const response = await fetch(`${OPENROUTER_BASE_URL}/images`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": window.location.origin,
          "X-Title": "Bloom AI Image Tools",
        },
        body: JSON.stringify(body),
        signal,
      });

      // As in the chat path: a cancel during the body read must propagate rather
      // than look like an empty response.
      const rawText = await response.text().catch(rethrowIfAbort);
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = { _nonJsonBody: rawText };
      }
      reportResponse(
        options?.onResponse,
        `${OPENROUTER_BASE_URL}/images`,
        modelForRequest,
        response.status,
        data,
        body,
      );

      if (!response.ok) {
        const detailMessage = getOpenRouterErrorDetail(data);
        if (hasFallbackModel && isModelUnavailableError(response.status, detailMessage)) {
          console.warn(
            `[openRouter] model "${modelForRequest}" unavailable (${response.status}); ` +
              `falling over to "${nextModelId}".`,
          );
          modelUnavailable = true;
          break;
        }
        throwOpenRouterHttpError(
          response.status,
          response.statusText,
          rawText,
          data,
          modelForRequest,
        );
      }

      const collectedImages: string[] = [];
      for (const entry of Array.isArray(data?.data) ? data.data : []) {
        if (typeof entry?.b64_json === "string" && entry.b64_json) {
          const mediaType =
            typeof entry.media_type === "string" && entry.media_type.startsWith("image/")
              ? entry.media_type
              : "image/png";
          collectedImages.push(`data:${mediaType};base64,${entry.b64_json}`);
        }
      }

      console.log("[openRouter] images-API response", {
        status: response.status,
        model: (data?.model as string) || modelForRequest,
        imagesReturned: collectedImages.length,
        cost: (data?.usage?.cost as number) ?? null,
        usage: data?.usage ?? null,
      });

      // What came back, in pixels, beside what was asked for. A result of a
      // size or shape nobody requested is otherwise invisible in the log, and
      // answering "did we ask wrongly or did the model ignore us?" then needs
      // the whole run done again (BL-16742). Measured off to one side so a
      // slow decode never holds up the result.
      if (collectedImages.length > 0) {
        void getImageDimensions(collectedImages[0]).then((returned) => {
          console.log("[openRouter] images-API result size", {
            requested: pixelSize ?? `(none; aspect ratio ${aspectRatio})`,
            returned: `${returned.width}x${returned.height}`,
            matchesRequest: pixelSize ? pixelSize === `${returned.width}x${returned.height}` : null,
          });
        });
      }

      if (collectedImages.length > 0) {
        return {
          imageData: collectedImages[0],
          images: collectedImages,
          duration: getNow() - startTime,
          model: (data?.model as string) || modelForRequest,
          cost: (data?.usage?.cost as number) ?? 0,
          usage: (data?.usage as Record<string, unknown>) ?? null,
        };
      }

      lastNoImageDetail =
        getOpenRouterErrorDetail(data) || rawText.slice(0, 300) || "an empty data array";
      if (attempt < MAX_IMAGE_ATTEMPTS - 1) {
        console.warn(
          `[openRouter] No image in images-API response (attempt ${attempt + 1}/${MAX_IMAGE_ATTEMPTS}); retrying.`,
        );
      }
    }

    if (!modelUnavailable) {
      break;
    }
  }

  throw new Error(
    `OpenRouter did not return an image. The images API responded with: ${lastNoImageDetail}`,
  );
};

/**
 * Uses OpenRouter image endpoints to generate or edit an image.
 * @param base64Images - Source images for editing/reference (data URLs). Empty array for generation.
 * @param prompt - Instruction sent to the model.
 * @param apiKey - OpenRouter API key. Sources (handled by caller):
 *   1. Playwright tests: injected via Vite's define from BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS
 *   2. App OAuth flow: obtained via OpenRouter OAuth and stored in localStorage
 *   3. App manual entry (future): user-provided key
 */
export const editImage = async (
  base64Images: string[],
  prompt: string,
  apiKey: string,
  modelId?: string,
  options?: EditImageOptions,
): Promise<EditImageResult> => {
  const startTime = getNow();
  const modelToUse = (modelId && modelId.trim()) || DEFAULT_IMAGE_MODEL;

  if (canUseLocalDummyModelWithoutApiKey(modelToUse)) {
    await applyDummyImageTestHooks(options?.signal);
    const sourceImage = (base64Images || []).find((image) => !!image);
    // The slot's page label says which book image this result is for, which is
    // what a tester wants to read off a dummy image. Without one, an edit falls
    // back to the prompt (an edit prompt is short and keeps results distinct),
    // but a generation does not: its composed prompt is paragraphs long, and
    // the dummy draws a stick person instead.
    const slotLabel = options?.targetSlotPageLabel?.trim() || null;
    const dummyText = sourceImage ? slotLabel || prompt : slotLabel;
    window.__bloomDummyLastText = dummyText;
    const dummyImage = await createLocalDummyImage(
      dummyText,
      options?.imageConfig?.aspectRatio,
      sourceImage,
      options?.imageConfig?.targetDimensions,
    );
    return {
      imageData: dummyImage,
      images: [dummyImage],
      duration: getNow() - startTime,
      model: LOCAL_DUMMY_MODEL_ID,
      cost: 0,
    };
  }

  const key = apiKey?.trim();
  if (!key) {
    throw new Error("OpenRouter API key is missing. Connect to OpenRouter to continue.");
  }

  const { signal, imageConfig } = options ?? {};
  const reasoningLevel = options?.reasoningLevel ?? "default";
  const localStartTime = getNow();
  const images = (base64Images || []).filter((x) => !!x);

  // Over the model's input ceiling is a 400 from OpenRouter after the upload,
  // so refuse it here, in words that say what to do about it.
  const tooMany = describeTooManyInputImages(modelToUse, images.length, options?.editImageCount);
  if (tooMany) throw new Error(tooMany);

  // Tool prompts refer to "the numbered input images listed above", so the
  // roster goes on the prompt for both endpoints, before the route is chosen.
  const roster = buildInputImageRoster(
    images.length,
    options?.imageLabels,
    options?.editImageCount,
  );
  const promptWithRoster = roster ? `${roster}\n\n${prompt}` : prompt;

  // A dedicated image model is served only by the images API; everything below
  // this point builds a chat/completions request it would reject outright.
  if (getOpenRouterEndpointForModel(modelToUse) === "images") {
    return editImageViaImagesApi(
      images,
      promptWithRoster,
      key,
      modelToUse,
      options,
      localStartTime,
    );
  }

  const hasImage = images.length > 0;

  const content: any[] = [{ type: "text", text: promptWithRoster }];
  if (hasImage) {
    const labels = options?.imageLabels ?? [];
    images.forEach((dataUrl, index) => {
      const label = labels[index]?.trim();
      if (label) {
        content.push({
          type: "text",
          text: `The next image shows "${label}". When the instructions mention "${label}", they refer to the subject of this image.`,
        });
      }
      const { base64, mimeType } = dataUrlToParts(dataUrl);
      content.push({
        type: "image_url",
        image_url: { url: `data:${mimeType};base64,${base64}` },
      });
    });
  }

  // Build image generation parameters for different providers.
  // - Gemini: image_config, whose image_size is one of "1K"|"2K"|"4K"
  // - other OpenAI (gpt-image-1, DALL-E, etc.): `size` as pixel dimensions
  // Which one a model takes is declared per model in the catalog. An id the
  // catalog does not list — an env override, or a key the registry has not
  // caught up with — falls back to the family prefix.
  const catalogSizeParameter = getModelInfoById(modelToUse)?.sizeParameter;
  const usesImageConfig = catalogSizeParameter
    ? catalogSizeParameter === "image_config.image_size"
    : modelToUse.startsWith("google/");

  const geminiAspectRatio = mapAspectRatioToGeminiAspectRatio(imageConfig?.aspectRatio);
  // Each model key has its own image_size ceiling, and the ceiling belongs to
  // the snapshot the key points at, not to the family: the stable Gemini keys
  // reject "4K" that their own "-preview" snapshots accept. Read it from the
  // catalog per candidate rather than guessing from the id, because a wrong
  // guess is a 400, not a smaller image.
  const requestedImageSize = sizeTokenToImageSizeTier(imageConfig?.size);

  // OpenAI-style size (pixel dimensions) for models that don't support
  // image_config. Set per candidate inside the failover loop below, because the
  // pixel size a model accepts is its own; this is only the starting value.
  const openAISize = mapAspectRatioToOpenAISize(imageConfig?.aspectRatio);

  // Ordered model keys to try, one HTTP request each (see
  // isModelUnavailableError for why we don't send these as a `models` array).
  // The first is the chosen model; any others are declared fallbacks, e.g. a
  // renamed/successor key listed via the catalog's `fallbackId`.
  const candidateModelIds = getRequestModelIds(modelToUse);

  const body: Record<string, any> = {
    // `model` is set per candidate inside the failover loop below.
    messages: [
      {
        role: "user",
        content,
      },
    ],
    modalities: ["text", "image"],
    stream: false,
    // The generated image is billed as output tokens in the SAME budget as any
    // reasoning/commentary text. Without an explicit ceiling, a "thinking"
    // model (e.g. Gemini 3 Flash) can spend the default completion budget on
    // reasoning and hit finish_reason="length" (MAX_TOKENS) BEFORE it emits the
    // image — surfacing as "did not return an image." Give image requests ample
    // headroom so reasoning + image both fit. (Image output itself is small:
    // <=2520 tokens even at 4K, so this budget is almost entirely for thinking.)
    max_tokens: 64_000,
    // Provider-specific image size parameters — only include what the model accepts
    // `image_config.image_size` is set per candidate inside the failover loop
    // below, because a fallback key can have a lower ceiling than the primary.
    ...(usesImageConfig
      ? {
          image_config: {
            ...(geminiAspectRatio ? { aspect_ratio: geminiAspectRatio } : {}),
            image_size: requestedImageSize,
          },
        }
      : { size: openAISize }),
  };

  // Gemini image endpoints fail to return an image in several DIFFERENT ways,
  // all observed with the exact same request resent. Every attempt uses the
  // reasoning effort the user asked for — we never silently change it:
  //   - empty response: finish_reason="stop" with 0 completion tokens (costs
  //     only the prompt). Transient; a plain retry usually succeeds.
  //   - text without image: the model answers the text part of a combined
  //     image+text prompt but skips the image. Also transient; retry.
  //   - truncation: reasoning consumes the same output-token budget as the
  //     image, so finish_reason="length"/MAX_TOKENS arrives before the image.
  //     The whole budget was spent (and billed) on thinking, so retrying the
  //     same request is the EXPENSIVE failure — don't. Fail immediately with
  //     a message telling the user to pick a lower reasoning level.
  //
  // We never send effort:"none": some image endpoints make reasoning
  // mandatory and reject "none" with a 400 ("Reasoning is
  // mandatory for this endpoint and cannot be disabled"). "default" (and an
  // explicit "none" request) omit the reasoning parameter entirely and leave
  // the decision to the model.
  const effort: string | null =
    reasoningLevel === "default" || reasoningLevel === "none" ? null : reasoningLevel;

  let lastNoImageDetail = "no text either";

  for (let modelIndex = 0; modelIndex < candidateModelIds.length; modelIndex += 1) {
    const modelForRequest = candidateModelIds[modelIndex];
    const hasFallbackModel = modelIndex < candidateModelIds.length - 1;
    const nextModelId = hasFallbackModel ? candidateModelIds[modelIndex + 1] : null;
    body.model = modelForRequest;
    if (usesImageConfig) {
      const sizeForRequest = resolveImageSizeTierForModel(modelForRequest, requestedImageSize);
      if (sizeForRequest !== requestedImageSize) {
        console.log(
          `[openRouter] "${modelForRequest}" accepts at most ` +
            `${getMaxImageSizeForModel(modelForRequest)}; sending ${sizeForRequest} ` +
            `instead of the requested ${requestedImageSize}.`,
        );
      }
      body.image_config.image_size = sizeForRequest;
    } else {
      // A pixel-size model: ask for the exact size when the catalog knows this
      // model and the caller knows what it wants, and otherwise keep the shape
      // the aspect ratio implies.
      const sizeRequest = resolveImageSizeRequest(modelForRequest, requestedImageSize, {
        desiredPixels: imageConfig?.targetDimensions,
        aspectRatio: imageConfig?.aspectRatio,
      });
      body.size = sizeRequest?.parameter === "size" ? sizeRequest.value : openAISize;
    }
    let modelUnavailable = false;

    for (let attempt = 0; attempt < MAX_IMAGE_ATTEMPTS; attempt += 1) {
      if (effort) {
        // We only need the image output, not the model's reasoning text.
        body.reasoning = { effort, exclude: true };
      } else {
        delete body.reasoning;
      }

      // Log the request parameters (never the image bytes) so the full request is
      // visible in the console without opening the Network panel.
      console.log("[openRouter] image request", {
        model: modelForRequest,
        attempt: attempt + 1,
        attemptsPlanned: MAX_IMAGE_ATTEMPTS,
        reasoningLevelRequested: reasoningLevel,
        reasoningEffortSent: effort ?? "(omitted — model default)",
        modalities: body.modalities,
        maxTokens: body.max_tokens,
        sizeOpenAI: body.size,
        imageConfigGemini: body.image_config,
        inputImageCount: images.length,
        promptChars: promptWithRoster.length,
        promptPreview:
          promptWithRoster.length > 300 ? `${promptWithRoster.slice(0, 300)}…` : promptWithRoster,
      });

      options?.beforeRequest?.();
      const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": window.location.origin,
          "X-Title": "Bloom AI Image Tools",
        },
        body: JSON.stringify(body),
        signal,
      });

      // If the user cancelled while the body was streaming, the read rejects with
      // AbortError — rethrow it so cancel propagates instead of being swallowed
      // into an empty body and treated as a retryable "no image" response.
      const rawText = await response.text().catch(rethrowIfAbort);
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = { _nonJsonBody: rawText };
      }
      reportResponse(
        options?.onResponse,
        `${OPENROUTER_BASE_URL}/chat/completions`,
        modelForRequest,
        response.status,
        data,
        body,
      );

      if (!response.ok) {
        const detailMessage = getOpenRouterErrorDetail(data);

        // Retired/renamed key, or one with no image-output endpoint: try the next
        // candidate model instead of failing the whole request.
        if (hasFallbackModel && isModelUnavailableError(response.status, detailMessage)) {
          console.warn(
            `[openRouter] model "${modelForRequest}" unavailable (${response.status}); ` +
              `falling over to "${nextModelId}".`,
          );
          modelUnavailable = true;
          break;
        }

        throwOpenRouterHttpError(
          response.status,
          response.statusText,
          rawText,
          data,
          modelForRequest,
        );
      }

      // Try to extract image(s) from chat-style response. Interleaved image
      // models can return MORE THAN ONE image (e.g. one per panel), so collect
      // them all in order rather than stopping at the first.
      const choice = data?.choices?.[0];
      const contentArray = choice?.message?.content;
      const imagesArray = choice?.message?.images;
      const finishReason = choice?.finish_reason ?? choice?.native_finish_reason ?? null;
      const returnedText =
        extractTextContent(contentArray) || normalizeErrorString(choice?.message?.text);

      const collectedImages: string[] = [];
      const addImage = (url: unknown) => {
        if (
          typeof url === "string" &&
          url.startsWith("data:image") &&
          !collectedImages.includes(url)
        ) {
          collectedImages.push(url);
        }
      };
      // Content array (some models return images here)
      if (Array.isArray(contentArray)) {
        for (const part of contentArray) {
          if (part?.type === "image_url" && part?.image_url?.url) addImage(part.image_url.url);
        }
      }
      // Images array (Gemini models return images here)
      if (Array.isArray(imagesArray)) {
        for (const part of imagesArray) {
          if (part?.type === "image_url" && part?.image_url?.url) addImage(part.image_url.url);
        }
      }
      // OpenAI-style b64_json data array (DALL·E / gpt-image)
      if (collectedImages.length === 0 && Array.isArray(data?.data)) {
        for (const entry of data.data) {
          if (entry?.b64_json) addImage(`data:image/png;base64,${entry.b64_json}`);
        }
      }

      // Log the response shape (counts/metadata only — never the image bytes).
      console.log("[openRouter] image response", {
        status: response.status,
        model: (data?.model as string) || modelForRequest,
        attempt: attempt + 1,
        reasoningEffortSent: effort ?? "(omitted — model default)",
        finishReason,
        imagesReturned: collectedImages.length,
        textChars: returnedText?.length ?? 0,
        textPreview: returnedText ? returnedText.slice(0, 400) : null,
        cost: (data?.usage?.cost as number) ?? null,
        usage: data?.usage ?? null,
      });

      if (collectedImages.length > 0) {
        return {
          imageData: collectedImages[0],
          images: collectedImages,
          duration: getNow() - localStartTime,
          model: (data?.model as string) || modelForRequest,
          cost: (data?.usage?.cost as number) ?? 0,
          text: extractTextContent(contentArray) || undefined,
        };
      }

      // No image. Diagnose what came back so the failure isn't opaque.
      const refusal = normalizeErrorString(choice?.message?.refusal);
      console.warn("[openRouter] No image in response.", {
        attempt,
        effort,
        model: (data?.model as string) || modelForRequest,
        finishReason,
        refusal: refusal || null,
        textPreview: returnedText ? returnedText.slice(0, 800) : null,
        hadContentArray: Array.isArray(contentArray),
        hadImagesArray: Array.isArray(imagesArray),
      });

      const detail =
        refusal ||
        returnedText ||
        (finishReason ? `finish_reason="${finishReason}"` : "") ||
        "no text either";
      lastNoImageDetail = detail.length > 300 ? `${detail.slice(0, 300)}…` : detail;

      const truncated = finishReason === "length" || finishReason === "MAX_TOKENS";
      if (truncated) {
        // The full output-token budget was spent (and billed) on reasoning, so
        // resending the same request would likely just burn it again. Tell the
        // user what to change instead of retrying or silently lowering it.
        const currentLevel =
          reasoningLevel === "default" || reasoningLevel === "none"
            ? "the model's default"
            : `"${reasoningLevel}"`;
        const lowerLevel =
          reasoningLevel === "high" ? '"medium"' : reasoningLevel === "medium" ? '"low"' : null;
        const suggestion = lowerLevel
          ? `Try lowering it to ${lowerLevel} in the model settings.`
          : reasoningLevel === "low"
            ? "Reasoning is already at the lowest level; try a smaller image size."
            : 'Try setting it to "low" in the model settings.';
        throw new Error(
          `The model spent its whole output budget thinking before producing the image. ` +
            `The reasoning level is currently ${currentLevel}. ${suggestion}`,
        );
      }

      if (attempt < MAX_IMAGE_ATTEMPTS - 1) {
        console.warn(
          `[openRouter] No image in response (attempt ${attempt + 1}/${MAX_IMAGE_ATTEMPTS}); retrying.`,
        );
      }
    }

    // The model served the request but never produced an image after every
    // retry. That's not a model-identity problem, so don't burn a fallback
    // model on it — surface the diagnostic below. (When the inner loop broke
    // because the model was unavailable, fall through to the next candidate.)
    if (!modelUnavailable) {
      break;
    }
  }

  throw new Error(
    `OpenRouter did not return an image. The model responded with: ${lastNoImageDetail}`,
  );
};

export const generateText = async (
  base64Images: string[],
  prompt: string,
  apiKey: string,
  options?: GenerateTextOptions,
): Promise<GenerateTextResult> => {
  const key = apiKey?.trim();
  if (!key) {
    throw new Error("OpenRouter API key is missing. Connect to OpenRouter to continue.");
  }

  const startTime = performance.now();
  const images = (base64Images || []).filter((x) => !!x);
  const modelToUse = (options?.modelId && options.modelId.trim()) || DEFAULT_TEXT_MODEL;
  const content: any[] = [{ type: "text", text: prompt }];

  for (const dataUrl of images) {
    const { base64, mimeType } = dataUrlToParts(dataUrl);
    content.push({
      type: "image_url",
      image_url: { url: `data:${mimeType};base64,${base64}` },
    });
  }

  // One HTTP request per candidate model id (see isModelUnavailableError) — the
  // chosen model first, then any declared fallback/successor keys.
  const candidateModelIds = getRequestModelIds(modelToUse);
  const baseRequest = {
    messages: [
      {
        role: "user",
        content,
      },
    ],
    stream: false,
  };

  // Text endpoints occasionally return an OK response with an EMPTY body
  // (finish_reason="stop", 0 completion tokens) — the same transient hiccup we
  // see with image calls. A plain retry usually succeeds. This matters most for
  // the break-comic flow, where a successful (and expensive, multi-minute) image
  // edit is followed by a cheap caption/probe text call: a single empty text
  // response here used to throw "OpenRouter did not return text" and discard all
  // the prior work. HTTP errors are NOT retried — they fail immediately as before.
  const MAX_TEXT_ATTEMPTS = 3;
  let accumulatedCost = 0;
  let lastModel = modelToUse;

  for (let modelIndex = 0; modelIndex < candidateModelIds.length; modelIndex += 1) {
    const modelForRequest = candidateModelIds[modelIndex];
    const hasFallbackModel = modelIndex < candidateModelIds.length - 1;
    const nextModelId = hasFallbackModel ? candidateModelIds[modelIndex + 1] : null;
    const requestBody = JSON.stringify({ model: modelForRequest, ...baseRequest });
    let modelUnavailable = false;

    for (let attempt = 0; attempt < MAX_TEXT_ATTEMPTS; attempt += 1) {
      const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": window.location.origin,
          "X-Title": "Bloom AI Image Tools",
        },
        body: requestBody,
        signal: options?.signal,
      });

      const rawText = await response.text().catch(rethrowIfAbort);
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = { _nonJsonBody: rawText };
      }
      reportResponse(
        options?.onResponse,
        `${OPENROUTER_BASE_URL}/chat/completions`,
        modelForRequest,
        response.status,
        data,
        { model: modelForRequest, ...baseRequest },
      );

      if (!response.ok) {
        const detailMessage = getOpenRouterErrorDetail(data);

        // Retired/renamed key, or one with no matching endpoint: try the next
        // candidate model instead of failing the whole request.
        if (hasFallbackModel && isModelUnavailableError(response.status, detailMessage)) {
          console.warn(
            `[openRouter] model "${modelForRequest}" unavailable (${response.status}); ` +
              `falling over to "${nextModelId}".`,
          );
          modelUnavailable = true;
          break;
        }

        throwOpenRouterHttpError(
          response.status,
          response.statusText,
          rawText,
          data,
          modelForRequest,
        );
      }

      // An empty attempt may still bill prompt tokens, so keep a running total.
      accumulatedCost += (data?.usage?.cost as number) ?? 0;
      lastModel = (data?.model as string) || modelForRequest;

      const text =
        extractTextContent(data?.choices?.[0]?.message?.content) ||
        normalizeErrorString(data?.choices?.[0]?.message?.text) ||
        normalizeErrorString(data?.output_text);

      if (text) {
        return {
          text: stripMarkdownCodeFence(text),
          duration: performance.now() - startTime,
          model: lastModel,
          cost: accumulatedCost,
        };
      }

      const finishReason =
        data?.choices?.[0]?.finish_reason ?? data?.choices?.[0]?.native_finish_reason ?? null;
      console.warn(
        `[openRouter] No text in response (attempt ${attempt + 1}/${MAX_TEXT_ATTEMPTS}).`,
        { model: lastModel, finishReason },
      );

      if (attempt === MAX_TEXT_ATTEMPTS - 1) {
        throw new Error(
          `OpenRouter did not return text after ${MAX_TEXT_ATTEMPTS} attempts.` +
            (finishReason ? ` (finish_reason="${finishReason}")` : ""),
        );
      }
    }

    // Reached only when the inner loop broke because the model was unavailable;
    // fall through to the next candidate. (No-text exhaustion throws above.)
    if (!modelUnavailable) {
      break;
    }
  }

  // Unreachable: the loop either returns or throws on the final attempt.
  throw new Error("OpenRouter did not return text.");
};

export const fetchOpenRouterCredits = async (
  apiKey: string,
  options?: FetchOpenRouterCreditsOptions,
): Promise<OpenRouterCredits> => {
  const key = apiKey?.trim();
  if (!key) {
    throw new Error("OpenRouter API key is missing. Connect to OpenRouter to continue.");
  }

  const response = await fetch(`${OPENROUTER_BASE_URL}/credits`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${key}`,
      "HTTP-Referer": window.location.origin,
      "X-Title": "Bloom AI Image Tools",
    },
    signal: options?.signal,
  });

  const rawText = await response.text().catch(() => "");
  let data: any = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = { _nonJsonBody: rawText };
  }

  if (!response.ok) {
    const detailMessage = getOpenRouterErrorDetail(data);
    const message = detailMessage || rawText || response.statusText || "";
    const preview = message.length > 500 ? `${message.slice(0, 500)}…` : message;
    throw new OpenRouterApiError(
      `Failed to fetch OpenRouter credits: ${response.status} ${preview}`,
      {
        status: response.status,
        detailMessage,
      },
    );
  }

  const normalize = (value: unknown): number => {
    const num = typeof value === "number" ? value : Number(value);
    return Number.isFinite(num) ? num : 0;
  };

  const totalCredits = normalize(data?.data?.total_credits);
  const totalUsage = normalize(data?.data?.total_usage);
  const remainingCredits = Math.max(0, totalCredits - totalUsage);

  return {
    totalCredits,
    totalUsage,
    remainingCredits,
  };
};
