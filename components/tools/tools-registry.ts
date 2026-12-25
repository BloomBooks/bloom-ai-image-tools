import AddPhotoAlternateOutlinedIcon from "@mui/icons-material/AddPhotoAlternateOutlined";
import AutoFixHighOutlinedIcon from "@mui/icons-material/AutoFixHighOutlined";
import HdOutlinedIcon from "@mui/icons-material/HdOutlined";
import BrushOutlinedIcon from "@mui/icons-material/BrushOutlined";
import CallSplitOutlinedIcon from "@mui/icons-material/CallSplitOutlined";
import ColorLensOutlinedIcon from "@mui/icons-material/ColorLensOutlined";
import ContentCutOutlinedIcon from "@mui/icons-material/ContentCutOutlined";
import CropFreeOutlinedIcon from "@mui/icons-material/CropFreeOutlined";
import Diversity3OutlinedIcon from "@mui/icons-material/Diversity3Outlined";
import GifBoxOutlinedIcon from "@mui/icons-material/GifBoxOutlined";
import GridViewOutlinedIcon from "@mui/icons-material/GridViewOutlined";
import PictureAsPdfOutlinedIcon from "@mui/icons-material/PictureAsPdfOutlined";
import TextFieldsOutlinedIcon from "@mui/icons-material/TextFieldsOutlined";
import TitleOutlinedIcon from "@mui/icons-material/TitleOutlined";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";
import { ColoringBookIcon } from "../Icons";
import { ToolDefinition, ToolParameter } from "../../types";
import {
  applyArtStyleToPrompt,
  artStyleHasCategory,
  DEFAULT_ART_STYLE_ID,
  getArtStyleById,
} from "../../lib/artStyles";
import {
  DEFAULT_CREATE_ASPECT_RATIO,
  MATCH_CONTAINER_ASPECT_RATIO,
  MATCH_IMAGE_ASPECT_RATIO,
} from "../../lib/aspectRatios";
import { ETHNICITY_CATEGORIES, getEthnicityByValue } from "../../lib/ethnicities";
import { BREAK_COMIC_EDIT_PROMPT } from "../../lib/breakComic";
import {
  CONTAINER_UPSCALE_TOKEN,
  LETTERBOX_INSTRUCTION_PARAM,
  RESOLVED_TARGET_PIXELS_PARAM,
} from "../../lib/upscale";
import { RESOLVED_IMAGE_KIND_PARAM } from "../../lib/imageKind";
import {
  buildGifAnimationDirectPrompt,
  buildGifAnimationSheetPrompt,
  DEFAULT_GIF_ENDING_OPTION,
  DEFAULT_GIF_FRAME_COUNT,
  GIF_ENDING_OPTIONS,
  GIF_FRAME_COUNT_OPTIONS,
  MODEL_MAKES_GIF_PARAM,
  parseGifEnding,
  parseGifFrameCount,
} from "../../lib/gifAnimationPrompt";

const ETHNICITY_OPTIONS = ETHNICITY_CATEGORIES.map((category) => category.label);
const DEFAULT_ETHNICITY_OPTION = ETHNICITY_OPTIONS[0] ?? "Asian (General)";
const PALETTE_COLOR_OPTIONS = ["3", "4", "5", "6", "7"] as const;
const COLORING_BOOK_STYLE_ID = "coloring-book-page";
const COLORING_BOOK_DIFFICULTY_OPTIONS = ["Simple", "Moderate", "Complex"] as const;
const DEFAULT_COLORING_BOOK_DIFFICULTY = COLORING_BOOK_DIFFICULTY_OPTIONS[1];
const COLORING_BOOK_COMPLEXITY_HINTS: Record<string, string> = {
  Simple:
    "Keep the page very simple, with large open areas, minimal background detail, and only a few bold interior lines.",
  Moderate:
    "Keep the page balanced for a typical coloring-book page, with readable detail, medium-density line work, and clear closed shapes.",
  Complex:
    "Allow richer detail and denser line work while keeping the outlines clean, closed, and still practical to color.",
};

// GPT Image 2.5 puts words into pictures that never asked for any: a caption
// along the bottom, a label on an object, a sign in the background. Every tool
// prompt ends with this line, except the tools whose job is text (they set
// `addsTextToImage`).
const NO_UNREQUESTED_TEXT_INSTRUCTION =
  "Do not add any text, lettering, captions, labels, signs, speech bubbles, or watermarks unless this request explicitly asks for text.";

/**
 * How much Improve Quality may change a picture. Each option's value picks its
 * prompt paragraph below, unless the pixel check calls the picture a line
 * drawing and IMPROVE_QUALITY_LINE_DRAWING_PROMPTS has another.
 */
const IMPROVE_QUALITY_CHANGE_PARAM = "changeAmount";
const IMPROVE_QUALITY_SHARPEN = "Just sharpen";
const IMPROVE_QUALITY_CLEAN_UP = "Sharpen and clean up";
const IMPROVE_QUALITY_REDRAW = "Recreate";
const IMPROVE_QUALITY_CHANGE_PROMPTS: Record<string, string> = {
  // The faithful-reproduction prompt. On its own it clears JPEG blocking to a
  // clean source's level, and it leaves a painting's texture and paper alone.
  [IMPROVE_QUALITY_SHARPEN]:
    "Reproduce this exact image at a higher resolution. Do not change the composition, subjects, colors, style, framing, or any content. Add only the fine detail, sharpness, and clean edges that a genuinely higher-resolution version of this same image would have.",
  [IMPROVE_QUALITY_CLEAN_UP]:
    "This picture may be a damaged copy: a scan or photo of a printed page, or a small, blurry or compressed file. Remove what the copying added and the original picture did not have: paper yellowing or tint, grain, stains, specks, halftone dots, blur, compression blocks, and ragged or broken edges on lines. Keep everything the original had: every line, shape, color, texture and shading in the same place, the same subjects, poses and faces, and the same composition and framing. Do not redraw, reinterpret or add anything.",
  // Asks the model to redraw every stroke, so the tool's "must stay exactly as
  // it is" closing sentence is left off (see omitPreserveInEdit).
  [IMPROVE_QUALITY_REDRAW]:
    "This picture may be a poor copy: a scan or photo of a printed page, or a small, blurry or rough file. Make a new, high-quality version of it, as it would look if it had been made again with care, in the same medium and style: draw its lines, edges, shading and color cleanly and crisply. You may change how every stroke and surface is drawn, but keep every subject, pose, face, expression and object as it is, in the same place, and keep the composition and framing. Do not add, remove or reinterpret anything: where part of the picture is unclear, keep it unclear rather than guessing what it shows.",
};

// Measured against a clean drawing degraded into an old scan: this keeps every
// line in place and clears paper and specks, where "finish this drawing"
// wording redraws the strokes.
const CLEAN_UP_LINE_DRAWING_PROMPT =
  "Restore this drawing to the condition it was in when the artist made it. This is an old printed or scanned copy: the paper has yellowed and picked up dust, stains, and specks, and the ink has faded, thinned, and broken up. None of that is part of the artwork. Bring every line back to the solid black ink it was originally drawn in, on clean white paper, and remove every speck, stain, and mark that the artist did not draw. Keep every deliberate stroke exactly as the artist made it: the same lines in the same places, with the same weight and character, the same composition, the same perspective, and the same framing. It stays a line drawing in the original's colors: a drawing in one color stays in that one color, with no hue introduced, no shapes filled, and no shading into solid volumes. Do not redraw, tidy, simplify, or add anything, and do not smooth away hatching or texture that the artist drew.";

/**
 * Follows Recreate's paragraph for a line drawing. Without its first sentence
 * the model keeps the yellowed or tinted paper of a scan, as part of the
 * picture's style; without its last, it drops the numbers from a diagram. A
 * paragraph of its own, because the model evals tell which option a run used by
 * the prompt's first paragraph.
 */
const RECREATE_LINE_DRAWING_INSTRUCTION =
  "This is a line drawing: draw it in solid black ink on clean white paper, with no paper color, grain, specks or stains, and no color or fill added. Keep any lettering and numbers that are in it.";

/**
 * What an option sends a line drawing in place of its own paragraph. Just
 * sharpen has none, so it never cleans up a picture that the pixel check took
 * for a line drawing.
 */
const IMPROVE_QUALITY_LINE_DRAWING_PROMPTS: Record<string, string> = {
  [IMPROVE_QUALITY_CLEAN_UP]: CLEAN_UP_LINE_DRAWING_PROMPT,
  [IMPROVE_QUALITY_REDRAW]: `${IMPROVE_QUALITY_CHANGE_PROMPTS[IMPROVE_QUALITY_REDRAW]}\n\n${RECREATE_LINE_DRAWING_INSTRUCTION}`,
};

/** The chosen How Much to Do option, or Sharpen and clean up when the params name none we know. */
const improveQualityChange = (params: Record<string, string>) => {
  const chosen = params[IMPROVE_QUALITY_CHANGE_PARAM]?.trim() ?? "";
  return Object.hasOwn(IMPROVE_QUALITY_CHANGE_PROMPTS, chosen) ? chosen : IMPROVE_QUALITY_CLEAN_UP;
};

const createAspectRatioParameter = (defaultValue: string): ToolParameter => ({
  name: "aspectRatio",
  label: "Shape",
  type: "aspect-ratio",
  defaultValue,
});

const HIDE_ASPECT_RATIO_TOOL_IDS = new Set([
  "pdf_to_images",
  // Keep the picture's own shape.
  "improve_quality",
  "coloring_book",
  "make_gif",
  "ethnicity",
  "apply_localized_characters",
  "break_comic_into_images",
  "change_style",
  "change_text",
  "custom",
  "generate_pallet",
  "improve_drawing",
  "remove_object",
  "stylized_title",
  // The shape here would be the sheet's, not a piece's: each piece is cut out
  // at its own bounding box afterwards, so it keeps its own shape whatever the
  // sheet is. A square sheet holds a tidy grid of both portrait and landscape
  // pieces, so there is nothing for a picker to do.
  "break_into_pieces",
]);

const shouldExposeAspectRatio = (tool: ToolDefinition) =>
  tool.outputType !== "text" &&
  tool.id !== "remove_background" &&
  tool.id !== "extract_cast_of_characters" &&
  !HIDE_ASPECT_RATIO_TOOL_IDS.has(tool.id);

const appendOptionalInstructions = (
  basePrompt: string,
  extraInstructions: string | undefined,
  prefix: string,
) => {
  const trimmedInstructions = extraInstructions?.trim();
  if (!trimmedInstructions) {
    return basePrompt;
  }

  return `${basePrompt}\n\n${prefix} ${trimmedInstructions}`;
};

/**
 * The tool that makes a brand-new image from a description, with no source image.
 * Named here because the workspace opens on it when the host launches us on an empty
 * book slot, which has nothing to edit.
 */
export const CREATE_IMAGE_TOOL_ID = "generate_image";

/**
 * Every tool that is defined, including the ones marked `disabled`. Use `TOOLS`
 * for anything the app offers; this list exists so a switched-off tool's
 * definition can still be read (tests, tooling).
 */
export const ALL_TOOLS: ToolDefinition[] = (
  [
    {
      id: CREATE_IMAGE_TOOL_ID,
      title: "Create an Image",
      description: "",
      group: "more",
      icon: AddPhotoAlternateOutlinedIcon,
      parameters: [
        {
          name: "prompt",
          label: "Image Description",
          type: "textarea",
          placeholder: "A cute robot playing chess in a park, children's book style",
        },
        {
          name: "styleId",
          label: "Style",
          type: "art-style",
          defaultValue: DEFAULT_ART_STYLE_ID,
          optional: true,
        },
        {
          // A picture made from nothing takes the image container's shape
          // inside Bloom; standalone, with no container, it is a square (see
          // lib/imageRequestPlan.ts).
          ...createAspectRatioParameter(MATCH_CONTAINER_ASPECT_RATIO),
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const promptText = (params.prompt || "").trim();
        const basePrompt = promptText || "Create a new illustration.";
        // The text half of this lives in NO_UNREQUESTED_TEXT_INSTRUCTION, which
        // every tool prompt gets.
        const noFrameReminder = "Do not add any frame.";
        return applyArtStyleToPrompt(`${basePrompt}\n\n${noFrameReminder}`, params.styleId);
      },
      referenceImages: "0+",
      editImage: false,
    },
    {
      id: "change_style",
      title: "Change Style",
      description: "Restyle the selected image.",
      group: "more",
      icon: BrushOutlinedIcon,
      parameters: [
        {
          name: "styleId",
          label: "",
          type: "art-style",
          defaultValue: DEFAULT_ART_STYLE_ID,
          excludeNoneStyle: true,
          excludeArtStyleIds: [COLORING_BOOK_STYLE_ID],
        },
        {
          name: "extraInstructions",
          label: "Extra Instructions",
          type: "textarea",
          placeholder: "Add any extra instructions...",
          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const selectedStyleId = params.styleId || DEFAULT_ART_STYLE_ID;
        const styleName = getArtStyleById(selectedStyleId)?.name || "the requested art direction";
        const extraInstructions = params.extraInstructions?.trim();
        const parts = [
          `Re-render this image using ${styleName}. Preserve the exact composition, characters, and lighting cues while only changing the rendering technique.`,
        ];
        if (artStyleHasCategory(selectedStyleId, "Line Art")) {
          // Every clause here is load-bearing against GPT Image, which redraws
          // rather than edits and will otherwise hand back a fully painted
          // illustration: it reads "polished illustration" as the target genre,
          // and says nothing about color unless the prompt does.
          parts.push(
            "The result stays a line drawing. Form comes from the lines and from hatching, not from filled or painted areas. Make the intended lines confident, and leave out stray pencil marks, smudges, and construction lines. Introduce no hue the original does not have, and do not fill shapes with color or shade them into solid volumes, unless the art direction below explicitly asks for color.",
          );
        }
        const styledPrompt = applyArtStyleToPrompt(parts.join(" "), selectedStyleId);
        if (!extraInstructions) {
          return styledPrompt;
        }
        return `${styledPrompt}\n\nExtra instructions: ${extraInstructions}`;
      },
      referenceImages: "0+",
      allowBatch: true,
    },
    {
      id: "break_into_pieces",
      title: "Break into Pieces",
      description: "Extract images that you can use in a game.",
      group: "games",
      icon: CallSplitOutlinedIcon,
      parameters: [
        {
          name: "furtherInstructions",
          label: "Further Instructions",
          type: "textarea",
          placeholder:
            "Optional: mention what to include, what to skip, or how toy-like the pieces should feel.",
          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const basePrompt =
          "Using the numbered input images listed above, design a clean sheet of separate game pieces derived from the visible characters, props, animals, and important objects. Convert the source into distinct standalone pieces that would be useful for a board game or storytelling game. Arrange the finished pieces in a tidy grid on a pure white background with generous spacing between items. Keep every piece fully visible and clearly separated from the others. No borders, no frames, no cut lines, no shadows, no labels, no captions, no numbering, and no extra scene background. Preserve the source design language, colors, and recognizable details while simplifying only as needed so each piece reads clearly as an individual cutout.";
        return appendOptionalInstructions(
          basePrompt,
          params.furtherInstructions,
          "Additional instructions to follow closely:",
        );
      },
      referenceImages: "1+",
      editImage: false,
      derivedResultMode: "split-images",
      // The tool has no shape picker (see HIDE_ASPECT_RATIO_TOOL_IDS), so this
      // is the shape it asks for, and it wins over any shape in the stored
      // parameters.
      hiddenAspectRatioDefault: "1:1",
    },
    {
      id: "extract_cast_of_characters",
      title: "Extract Cast of Characters",
      stepNumber: 1,
      group: "localize",
      icon: Diversity3OutlinedIcon,
      parameters: [
        {
          name: "splitIntoSeparateFiles",
          label: "Split into separate files",
          type: "checkbox",
          defaultValue: "false",
          optional: true,
        },
        {
          name: "furtherInstructions",
          label: "Further Instructions",
          type: "textarea",

          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const shouldSplit = params.splitIntoSeparateFiles === "true";
        const basePrompt = shouldSplit
          ? "Using the numbered input images listed above, create a single clean extraction sheet that contains one full-body standalone cutout for each distinct main character shown in the book. Include each character only once, even if they appear multiple times across the references. The supplied reference images are the primary source of truth for each character's appearance. Preserve each character's recognizable features, clothing, colors, proportions, and art style so these cutouts can be reused later for character consistency. Arrange the finished character cutouts in a tidy grid on a pure white background with generous spacing between characters and large empty white gutters between each cutout. Keep every character fully visible and clearly separated from the others. Each character must stand alone as an individual cutout with no touching, no overlap, and no shared outlines or connected shadows between characters, so the final sheet can be split into one file per character. Exclude background scenery, speech bubbles, text, frames, props that are not part of the character, and incidental objects unless they are essential worn items. Leave only a small white margin around each character itself, but keep the spaces between characters large and obvious. No borders, no labels, no captions, no numbering, and no extra scene background."
          : "Using the numbered input images listed above, create a single clean cast sheet that contains one full-body standalone view of each distinct main character shown in the book. Include each character only once, even if they appear multiple times across the references. The supplied reference images are the primary source of truth for each character's appearance. Preserve each character's recognizable features, clothing, colors, proportions, and art style so this cast sheet can be reused later for character consistency. Arrange the characters in a tidy grid on a pure white background with generous spacing between them and large empty white gutters between each character. Keep every character fully visible and clearly separated from the others, but present the result as one complete cast sheet image rather than separate files. Exclude background scenery, speech bubbles, text, frames, props that are not part of the character, and incidental objects unless they are essential worn items. Leave only a small white margin around each character itself, but keep the spaces between characters large and obvious. No borders, no labels, no captions, no numbering, and no extra scene background.";
        const extraInstructions = params.furtherInstructions?.trim();
        if (!extraInstructions) {
          return basePrompt;
        }

        return `${basePrompt}\n\nUse these extra notes only to identify which characters to include or skip, or to call out details to preserve. Do not let these notes override the visual evidence in the supplied reference images: ${extraInstructions}`;
      },
      referenceImages: "1+",
      editImage: false,
      derivedResultMode: "split-images",
      keepDerivedSourceSheet: true,
      recommendedModelIds: ["google/gemini-nano-banana-3", "openai/gpt-image-2.5-sunburst"],
    },
    {
      id: "apply_localized_characters",
      preserveInEdit:
        "the scene composition, the background, the camera angle, the poses, the expressions, the lighting, and the art style.",
      title: "Apply Localized Characters",
      stepNumber: 3,
      group: "localize",
      icon: Diversity3OutlinedIcon,
      parameters: [
        {
          name: "furtherInstructions",
          label: "Further Instructions",
          type: "textarea",
          placeholder:
            "Optional: explain which references map to which characters, or note any details to preserve.",
          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const basePrompt =
          "The numbered input images are listed above: the image to edit is the scene, and each reference image is a localized character design. Update the characters in the scene to match those localized character designs. Preserve the original scene composition, background, camera angle, pose, expressions, lighting, clothing intent, and overall art style unless the references clearly require a character-design change. Keep each localized character recognizable and consistent with the supplied references, especially hair and facial features, and replace only the character design details needed to match the localized cast.";
        return appendOptionalInstructions(
          basePrompt,
          params.furtherInstructions,
          "Additional instructions to follow closely:",
        );
      },
      referenceImages: "1+",
      // Batch-eligible: edits the single target image against the shared
      // reference set and produces exactly one image result.
      allowBatch: true,
    },
    {
      id: "make_gif",
      title: "Make GIF",
      description:
        "Turn one reference image into a short looping animation sheet and encode it as a GIF.",
      group: "games",
      icon: GifBoxOutlinedIcon,
      parameters: [
        {
          name: "animationDescription",
          label: "Describe the Animation",
          type: "textarea",
          placeholder:
            "Optional: describe the motion, such as blinking, waving, hopping, or turning around.",
          optional: true,
        },
        {
          name: "frameCount",
          label: "Frames",
          type: "select",
          options: GIF_FRAME_COUNT_OPTIONS.map(String),
          defaultValue: String(DEFAULT_GIF_FRAME_COUNT),
        },
        {
          name: "ending",
          label: "Ending",
          type: "select",
          options: [...GIF_ENDING_OPTIONS],
          defaultValue: DEFAULT_GIF_ENDING_OPTION,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        // A model that returns the GIF itself is asked for the animation.
        // Every other model draws a sprite sheet with magenta boxes: the
        // generator registers each frame to the box it drew (best measured
        // stability), the slicer cuts on exact known rectangles, and any
        // compliance failure is obvious on the kept sheet. The invisible-grid
        // slicing remains the automatic fallback when a model doesn't draw
        // usable boxes.
        const basePrompt =
          params[MODEL_MAKES_GIF_PARAM] === "true"
            ? buildGifAnimationDirectPrompt(parseGifEnding(params.ending))
            : buildGifAnimationSheetPrompt(
                parseGifFrameCount(params.frameCount),
                parseGifEnding(params.ending),
                { magentaBoxes: true },
              );
        return appendOptionalInstructions(
          basePrompt,
          params.animationDescription,
          "Animate this specific action:",
        );
      },
      referenceImages: "1",
      editImage: false,
      // Nano Banana 3 draws a sprite sheet that the app cuts into frames;
      // GPT Image 2.6 Sunburst returns the GIF itself. Measured 2026-12-09
      // through the app from one 1024x1024 picture: a Nano Banana 3 sheet
      // cost $0.058 and made a 12-frame GIF; a Sunburst GIF cost $0.045 for
      // 9 frames at 512x512.
      modelIds: ["google/gemini-nano-banana-3", "openai/gpt-image-2.6-sunburst"],
      recommendedModelIds: ["google/gemini-nano-banana-3", "openai/gpt-image-2.6-sunburst"],
      derivedResultMode: "animated-gif",
      // Keep the raw sprite sheet in history next to the GIF so a bad result
      // can be diagnosed (was it drawn wrong, or cut wrong?).
      keepDerivedSourceSheet: true,
      // The sheet layout (2 wide rows of portrait-ish cells) wants a wide
      // canvas, and more pixels means more usable per-frame resolution at the
      // same per-image price — so skip the shape picker and always ask big.
      hiddenAspectRatioDefault: "16:9",
      hiddenSizeDefault: "2k",
    },
    {
      // One tool whose prompt follows the How Much to Do choice and the kind of
      // picture it is given (see IMPROVE_QUALITY_CHANGE_PARAM).
      // The run path checks each image's pixels for a line drawing
      // (lib/imageKind.ts); the user is not asked.
      id: "improve_quality",
      detailedEdit: true,
      detectsImageKind: true,
      preserveInEdit: "the composition, the subjects, the colors, the style, and the framing.",
      title: "Improve Quality",
      description: "Make the image sharp, clean, and large enough for this page.",
      group: "enhance",
      icon: HdOutlinedIcon,
      parameters: [
        {
          name: IMPROVE_QUALITY_CHANGE_PARAM,
          label: "How Much to Do",
          type: "select",
          options: [IMPROVE_QUALITY_SHARPEN, IMPROVE_QUALITY_CLEAN_UP, IMPROVE_QUALITY_REDRAW],
          optionDetails: {
            [IMPROVE_QUALITY_SHARPEN]: {
              description:
                "Makes the picture larger and sharper, and changes nothing else. Stains, specks and paper color stay as they are.",
            },
            [IMPROVE_QUALITY_CLEAN_UP]: {
              description:
                "Sharpens the picture and removes what printing or scanning added, such as specks, stains, yellowed paper and blur. Keeps everything in the picture as it is.",
            },
            [IMPROVE_QUALITY_REDRAW]: {
              description:
                "Makes the picture again, clean and crisp, in the same style. Best for very rough or tiny pictures. Check faces and small details afterward.",
            },
          },
          defaultValue: IMPROVE_QUALITY_CLEAN_UP,
        },
        {
          name: "targetResolution",
          // "Size" shares the other size pickers' string; the control only shows
          // outside Bloom, where it is the HD/2K/4K menu.
          label: "Size",
          type: "target-resolution",
          defaultValue: CONTAINER_UPSCALE_TOKEN,
        },
      ],
      // Recreate remakes every stroke, which the "must stay exactly as it is"
      // sentence would forbid.
      omitPreserveInEdit: (params: Record<string, string>) =>
        improveQualityChange(params) === IMPROVE_QUALITY_REDRAW,
      promptTemplate: (params: Record<string, string>) => {
        // Filled by the run path from its check of the picture's pixels.
        const isLineDrawing = params[RESOLVED_IMAGE_KIND_PARAM]?.trim() === "line-art";
        const change = improveQualityChange(params);
        const parts = [
          (isLineDrawing && IMPROVE_QUALITY_LINE_DRAWING_PROMPTS[change]) ||
            IMPROVE_QUALITY_CHANGE_PROMPTS[change],
        ];
        // Both filled by the run path, which is the only place that knows the
        // resolved pixel target (the selector stores a tier token). A
        // letterboxed run gets the padding paragraph instead of the size
        // sentence, since the canvas is not the picture's shape.
        const letterboxInstruction = params[LETTERBOX_INSTRUCTION_PARAM]?.trim();
        const resolvedTargetPixels = params[RESOLVED_TARGET_PIXELS_PARAM]?.trim();
        if (letterboxInstruction) {
          parts.push(letterboxInstruction);
        } else if (resolvedTargetPixels) {
          parts.push(
            `The output should be approximately ${resolvedTargetPixels} pixels (same shape as the input).`,
          );
        }
        return parts.join("\n\n");
      },
      referenceImages: "0",
      // GPT Image 2.5 only. Asked for a canvas of a different shape from the
      // picture, it keeps the picture's proportions and letterboxes with solid
      // bars as told, so an image outside a model's shape limits can still be
      // scaled up and cropped back. No other model has been checked for that,
      // so the tool offers only this one.
      modelIds: ["openai/gpt-image-2.5-sunburst"],
      recommendedModelIds: ["openai/gpt-image-2.5-sunburst"],
      // It keeps a picture's shape, but leaves ragged lines ragged, and its "Sharpen and clean up"
      // of a tiny drawing was the drawing enlarged (2026-12-25).
      weakModelIds: ["google/gemini-nano-banana-3"],
      allowBatch: true,
    },
    {
      id: "change_text",
      preserveInEdit:
        "the font, the lettering style and color, the position and size of the text, the background behind it, and every other part of the image.",
      title: "Change Text",
      description:
        "Replace specific text in the image. Use this to localize images that contain text.",
      group: "text",
      icon: TextFieldsOutlinedIcon,
      parameters: [
        {
          name: "match",
          label: "Text to Match",
          type: "text",
          placeholder: 'e.g. "Once upon a time"',
        },
        {
          name: "replace",
          label: "New Text",
          type: "text",
          placeholder: 'e.g. "In a galaxy far away"',
        },
      ],
      promptTemplate: (params: Record<string, string>) =>
        `Change the text "${params.match}" to "${params.replace}" in this image. Maintain the font style and background.`,
      // This tool is here to put text in the image.
      addsTextToImage: true,
      referenceImages: "0",
      allowBatch: true,
      recommendedModelIds: ["google/gemini-nano-banana-3", "openai/gpt-image-2.5-sunburst"],
    },
    {
      id: "break_comic_into_images",
      // Switched off: the splitter is not reliable enough to ship. Everything
      // below is kept so it can be switched back on by removing this line.
      disabled: true,
      title: "Break Comic into Images",
      description:
        "Aims to split a multi-frame comic into individual panels, with text extracted and stored as captions. If it works, you can then copy each extracted panel and then paste both into the image and the text box of a Bloom page.",
      group: "more",
      icon: GridViewOutlinedIcon,
      parameters: [
        {
          name: "furtherInstructions",
          label: "Further Instructions",
          type: "textarea",
          placeholder:
            "Optional: note which panels to include or skip, or anything to preserve (e.g. the title banner).",
          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) =>
        appendOptionalInstructions(
          BREAK_COMIC_EDIT_PROMPT,
          params.furtherInstructions,
          "Additional instructions for the illustrations:",
        ),
      referenceImages: "0",
      editImage: true,
      // GPT Image 2.5 Sunburst is the recommended engine for splitting comics
      // apart; the remaining catalog models stay selectable as alternatives.
      // Watch for sanitizing here: a model can redraw scenes it dislikes while
      // extracting, and Sunburst has not been tested for that.
      recommendedModelIds: ["openai/gpt-image-2.5-sunburst"],
      // Leave reasoning at the model default for the cleanup-edit image call.
      // With reasoning forced on, the model "plans a better poster" and
      // redraws the artwork wholesale; the faithful runs all omitted the
      // reasoning parameter.
      imageReasoningLevel: "default",
      derivedResultMode: "split-images",
      keepDerivedSourceSheet: true,
      captionsFromTextChannel: true,
      splitByComponents: true,
      autoSizeFromInput: true,
    },
    {
      id: "coloring_book",
      title: "Coloring Book",
      description: "",
      group: "more",
      icon: ColoringBookIcon,
      parameters: [
        {
          name: "difficulty",
          label: "Difficulty",
          type: "select",
          options: [...COLORING_BOOK_DIFFICULTY_OPTIONS],
          defaultValue: DEFAULT_COLORING_BOOK_DIFFICULTY,
        },
        {
          name: "targetResolution",
          // "Size" shares the other size pickers' string; the control only shows
          // outside Bloom, where it is the HD/2K/4K menu.
          label: "Size",
          type: "target-resolution",
          defaultValue: CONTAINER_UPSCALE_TOKEN,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const selectedDifficulty = params.difficulty?.trim() || DEFAULT_COLORING_BOOK_DIFFICULTY;
        const complexityHint =
          COLORING_BOOK_COMPLEXITY_HINTS[selectedDifficulty] ||
          COLORING_BOOK_COMPLEXITY_HINTS[DEFAULT_COLORING_BOOK_DIFFICULTY];

        const parts = [
          "Re-render this image as a children's coloring book page. Preserve the characters, their poses, the major recognizable objects, and how they are all arranged relative to each other, while converting everything to clean black outlines on a white background.",
          "A background that is only color, such as a plain sky, leaves blank paper in a coloring page. When it would leave a wide blank area on any side, enlarge the whole drawing evenly and center it so that it fills the page, with a small margin on each side where the original cuts nothing off. Leave out nothing and add nothing to fill the space. Never complete what the original shows only in part: a figure whose legs are cut off by the bottom edge of the original must be cut off at the same place by the bottom edge of the page, its lines running all the way to that edge, with no feet or shoes drawn. When the scene already fills the page, keep its composition as it is.",
          `Difficulty: ${selectedDifficulty}. ${complexityHint}`,
          "Keep interior regions open and white for coloring. Do not use large solid black filled areas; use black only for outlines and small necessary detail accents.",
          "Art direction (Coloring Book Outline): Children's coloring book page, clean black outlines, white background, no shading, no greyscale, closed shapes for coloring, crisp vector-like lines.",
        ];
        // Both filled by the run path, which is the only place that knows the
        // resolved pixel target (the selector stores a tier token). A
        // letterboxed run gets the padding paragraph instead of the size
        // sentence, since the canvas is not the picture's shape.
        const letterboxInstruction = params[LETTERBOX_INSTRUCTION_PARAM]?.trim();
        const resolvedTargetPixels = params[RESOLVED_TARGET_PIXELS_PARAM]?.trim();
        if (letterboxInstruction) {
          parts.push(letterboxInstruction);
        } else if (resolvedTargetPixels) {
          parts.push(
            `The output should be approximately ${resolvedTargetPixels} pixels (same shape as the input).`,
          );
        }
        return parts.join("\n\n");
      },
      referenceImages: "0",
      // GPT Image 2.5 only, for the same reason Improve Quality pins it: asked
      // for a canvas of a different shape from the picture, it letterboxes with
      // solid bars as told, and no other model has been checked for that.
      modelIds: ["openai/gpt-image-2.5-sunburst"],
      weakModelIds: ["google/gemini-nano-banana-3"],
      allowBatch: true,
    },
    {
      id: "stylized_title",
      preserveInEdit:
        "the whole illustration underneath, including the composition, the characters and their faces, and the colors.",
      title: "Add Stylized Title",
      description: "",
      group: "text",
      icon: TitleOutlinedIcon,
      parameters: [
        {
          name: "title",
          label: "Title Text",
          type: "text",
          placeholder: "The Big Adventure",
        },
        {
          name: "style",
          label: "Style",
          type: "select",
          options: ["Playful", "Gothic", "Handwritten", "Neon", "Storybook"],
          defaultValue: "Storybook",
        },
      ],
      promptTemplate: (params: Record<string, string>) =>
        `Add a stylized title "${params.title}" to this image. Use a ${params.style} font style that fits a children's book.`,
      // This tool is here to put text in the image.
      addsTextToImage: true,
      referenceImages: "0",
      allowBatch: true,
    },

    {
      id: "ethnicity",
      preserveInEdit:
        "the pose, the facial expression, the clothing, the background, the composition, the lighting, and the art style.",
      title: "Change Ethnicity",
      stepNumber: 2,
      description: "",
      group: "localize",
      icon: Diversity3OutlinedIcon,
      parameters: [
        {
          name: "ethnicity",
          label: "Ethnicity",
          type: "select",
          options: ETHNICITY_OPTIONS,
          defaultValue: DEFAULT_ETHNICITY_OPTION,
        },
        {
          name: "character",
          label: "Target Character (optional; leave blank for all)",
          type: "text",
          placeholder: "e.g. the boy, the girl",
          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const character = params.character?.trim() || "all characters in the image";
        const selectedEthnicity =
          getEthnicityByValue(params.ethnicity) ?? ETHNICITY_CATEGORIES[0] ?? null;
        const label =
          selectedEthnicity?.label || params.ethnicity?.trim() || "the requested ethnicity";
        const description = selectedEthnicity?.description?.trim();
        const ethnicityDetails = description ? `${label}. Appearance cues: ${description}` : label;

        return `Change the ethnicity of ${character} to ${ethnicityDetails}. Maintain the pose, clothing, and art style. Do not put the people in traditional clothing unless the original image had that. Just show them in everyday clothes common to this region, unless I direct you otherwise.`;
      },
      referenceImages: "0",
      allowBatch: true,
    },
    {
      id: "custom",
      title: "Custom Edit",
      description: "Edit the image, optionally with additional reference images.",
      group: "enhance",
      icon: TuneOutlinedIcon,
      parameters: [
        {
          name: "prompt",
          label: "Instructions",
          type: "textarea",
          placeholder: "Describe how to change the image...",
        },
      ],
      promptTemplate: (params: Record<string, string>) => params.prompt,
      referenceImages: "0+",
      allowBatch: true,
    },
    {
      // Misspelled, but it stays: saved history and model choices store it, analytics
      // events report it, and Bloom's localization ids are built from it.
      id: "generate_pallet",
      title: "Generate Palette",
      description:
        "Create a simple reference color palette, optionally based on a reference image.",
      group: "more",
      icon: ColorLensOutlinedIcon,
      parameters: [
        {
          name: "instructions",
          label: "Further Instructions",
          type: "textarea",
          placeholder: "Add any extra instructions...",
          optional: true,
        },
        {
          name: "numberOfColors",
          label: "Number of Colors",
          type: "select",
          options: [...PALETTE_COLOR_OPTIONS],
          defaultValue: "5",
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const numberOfColors = params.numberOfColors?.trim() || "5";
        const instructions = params.instructions?.trim();
        const basePrompt = `Create a numbered row of exactly ${numberOfColors} square color swatches on a plain white background. Fill each square with one distinct solid color. Choose colors that form a cohesive, representative palette drawn from the reference image when one is provided. If additional instructions are provided, treat them as a primary art-direction brief for the palette and let them strongly influence the color choices. Prefer distinctive, nuanced, theme-appropriate colors instead of generic default primaries unless the reference or instructions clearly call for them. Do not draw objects, scenes, gradients, shadows, textures, or extra decoration; output only the numbered swatches.`;
        if (!instructions) {
          return basePrompt;
        }
        return `${basePrompt}\n\nTheme and palette guidance to follow closely: ${instructions}`;
      },
      // The swatches are numbered, and the numbers are text the tool asks for.
      addsTextToImage: true,
      referenceImages: "0+",
      editImage: false,
      hiddenAspectRatioDefault: "21:9",
    },
    {
      id: "improve_drawing",
      // Switched off while Improve Quality is tried in its place. Everything
      // below is kept so it can be switched back on by removing this line.
      disabled: true,
      preserveInEdit:
        "the composition and framing, every character and their identity, faces, clothing and position, the colors and color tone, the art medium, and the level of detail.",
      title: "Improve Drawing",
      description: "Correct anatomy and perspective while keeping everything else identical.",
      group: "enhance",
      icon: AutoFixHighOutlinedIcon,
      parameters: [
        {
          name: "furtherInstructions",
          label: "Further Instructions",
          type: "textarea",
          placeholder: "Optional: anything specific to fix or preserve.",
          optional: true,
        },
      ],
      promptTemplate: (params: Record<string, string>) => {
        const basePrompt =
          "Edit to make anatomy and perspective and realistic.  E.g. ratio of body size, head size, hand size. Make no other changes. Do not increase detail. Use the same media, some color tone.";
        return appendOptionalInstructions(
          basePrompt,
          params.furtherInstructions,
          "Additional instructions to follow closely:",
        );
      },
      referenceImages: "0",
      // Only offer these engines: GPT Image 2.5 Sunburst (default) and Nano
      // Banana 3. Other catalog models are hidden.
      modelIds: ["openai/gpt-image-2.5-sunburst", "google/gemini-nano-banana-3"],
      recommendedModelIds: ["openai/gpt-image-2.5-sunburst"],
      allowBatch: true,
    },
    {
      id: "remove_object",
      preserveInEdit:
        "every other object and character, their positions, the composition and framing, the lighting, the colors, and the art style.",
      title: "Remove Object",
      description: "Remove unwanted objects or artifacts.",
      group: "games",
      icon: ContentCutOutlinedIcon,
      parameters: [
        {
          name: "target",
          label: "Object to Remove",
          type: "text",
          placeholder: "e.g. the red ball, background clutter",
        },
      ],
      promptTemplate: (params: Record<string, string>) =>
        `Clean up the image by removing ${params.target}. Infill the area naturally to match the surrounding background.`,
      referenceImages: "0",
      allowBatch: true,
    },
    {
      id: "remove_background",
      title: "Remove Background",
      description: "Replace the background with transparency.",
      group: "games",
      icon: CropFreeOutlinedIcon,
      parameters: [],
      promptTemplate: () => `Replace the background with transparency.`,
      referenceImages: "0",
      allowBatch: true,
    },
    {
      id: "pdf_to_images",
      // Switched off for Bloom 6.5: it renders whole pages, and taking the
      // pictures out of the PDF instead waits for 6.6 (BL-16899). Everything
      // below is kept so it can be switched back on by removing this line.
      disabled: true,
      title: "PDF to Images",
      description: "Convert a PDF into a series of images. Free.",
      group: "more",
      icon: PictureAsPdfOutlinedIcon,
      parameters: [],
      // No model call: a local tool has no prompt. Kept for the shared interface.
      promptTemplate: () => "",
      // The one button that is not "Go": it opens a file picker rather than
      // running anything.
      actionButtonLabel: "Choose PDF…",
      referenceImages: "0",
      editImage: false,
      localOnly: true,
    },
  ] as ToolDefinition[]
)
  .map((tool) => {
    // Appended here rather than written into each promptTemplate, so a tool
    // added later carries them without anyone remembering to.
    const preserveLine = tool.preserveInEdit
      ? `Change only what is asked for above. Everything else must stay exactly as it is in the original, including ${tool.preserveInEdit}`
      : null;
    const textLine = tool.addsTextToImage ? null : NO_UNREQUESTED_TEXT_INSTRUCTION;

    if (!preserveLine && !textLine) {
      return tool;
    }

    return {
      ...tool,
      promptTemplate: (params: Record<string, string>) => {
        const prompt = tool.promptTemplate(params);
        // Nothing to amend when there is no prompt: a local tool has none (see
        // pdf_to_images), and a template that reads a parameter straight out of
        // `params` returns undefined when the caller left it out (see custom).
        if (!prompt?.trim()) {
          return prompt;
        }
        const closing = [tool.omitPreserveInEdit?.(params) ? null : preserveLine, textLine].filter(
          (line): line is string => Boolean(line),
        );
        return closing.length ? `${prompt}\n\n${closing.join(" ")}` : prompt;
      },
    };
  })
  .map((tool) => {
    if (!shouldExposeAspectRatio(tool)) {
      return tool;
    }

    if (tool.parameters.some((parameter) => parameter.name === "aspectRatio")) {
      return tool;
    }

    return {
      ...tool,
      parameters: [
        ...tool.parameters,
        // An edit keeps its image's shape unless the user says otherwise; a
        // picture made from nothing with no declared default is a square.
        createAspectRatioParameter(
          tool.editImage === false ? DEFAULT_CREATE_ASPECT_RATIO : MATCH_IMAGE_ASPECT_RATIO,
        ),
      ],
    };
  });

/** The tools the app offers: every defined tool that is not switched off. */
export const TOOLS: ToolDefinition[] = ALL_TOOLS.filter((tool) => !tool.disabled);

/**
 * A stored tool id, or null when it names no tool this build offers. Saved state
 * outlives the tool list, and an id that matches nothing leaves the workspace with
 * a tool selected and no tool to show for it.
 */
export const resolveStoredToolId = (toolId: string | null | undefined): string | null =>
  toolId && TOOLS.some((tool) => tool.id === toolId) ? toolId : null;
