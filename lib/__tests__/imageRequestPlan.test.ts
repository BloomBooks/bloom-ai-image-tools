import { describe, expect, it } from "vitest";
import { ALL_TOOLS, TOOLS } from "../../components/tools/tools-registry";
import type { ToolDefinition } from "../../types";
import {
  AUTO_ASPECT_RATIO,
  MATCH_CONTAINER_ASPECT_RATIO,
  MATCH_IMAGE_ASPECT_RATIO,
} from "../aspectRatios";
import { DEFAULT_SIZE_TOKEN, pixelsForTier, snapToOpenAiImageSize } from "../imageSizes";
import {
  describeShapeRequest,
  planImageRequest,
  predictOutputPixels,
  requestedShapeRule,
  type ImageRequestPlanInput,
} from "../imageRequestPlan";
import { getModelInfoById, resolveImageSizeRequest } from "../modelsCatalog";
import { SIZE_TIER_TOKENS } from "../slotTarget";
import { toolRequiresEditImage } from "../toolHelpers";
import { resolveAutoTarget } from "../upscale";

const SUNBURST = getModelInfoById("openai/gpt-image-2.5-sunburst");
type PixelSizeLike = { width: number; height: number };
const NANO_BANANA_3 = getModelInfoById("google/gemini-nano-banana-3");
const SUNBURST_2_6 = getModelInfoById("openai/gpt-image-2.6-sunburst");

const getTool = (id: string): ToolDefinition => {
  // ALL_TOOLS, not TOOLS: a test may name a tool that is switched off (see
  // `disabled` on ToolDefinition), and its definition is still worth covering.
  const tool = ALL_TOOLS.find((t) => t.id === id);
  if (!tool) throw new Error(`missing tool ${id}`);
  return tool;
};

// No tool in the registry offers a size picker now — every one of them takes
// the image container's size — but a tool definition can still carry one, and
// a picked tier is still planned for. This gives a copy of Create an Image one.
const withSizePicker = (tool: ToolDefinition): ToolDefinition => ({
  ...tool,
  parameters: [
    ...tool.parameters,
    { name: "size", label: "Size", type: "size", options: [...SIZE_TIER_TOKENS] },
  ],
});

const planFor = (
  toolId: string,
  overrides: Partial<ImageRequestPlanInput> = {},
): { plan: ReturnType<typeof planImageRequest>; input: ImageRequestPlanInput } => {
  const tool = getTool(toolId);
  const input: ImageRequestPlanInput = {
    tool,
    params: {},
    toolModel: SUNBURST,
    requiresEditImage: toolRequiresEditImage(tool),
    targetImageResolution: null,
    hostTarget: null,
    ...overrides,
  };
  return { plan: planImageRequest(input), input };
};

describe("requestedShapeRule", () => {
  it("keeps a rule and a ratio the model offers", () => {
    const tool = getTool("generate_image");
    expect(requestedShapeRule(tool, { aspectRatio: MATCH_IMAGE_ASPECT_RATIO }, NANO_BANANA_3)).toBe(
      MATCH_IMAGE_ASPECT_RATIO,
    );
    expect(requestedShapeRule(tool, { aspectRatio: "16:9" }, NANO_BANANA_3)).toBe("16:9");
  });

  it("falls back to the tool's rule for a stored ratio the model does not offer", () => {
    // Picked under a model with a wider menu; this model's Shape menu shows
    // the rule instead, so the run follows the rule too.
    const unsupported = { aspectRatio: "16:9" };
    const narrowModel = { ...NANO_BANANA_3!, supportedAspectRatios: ["1:1", "3:2", "2:3"] };
    expect(requestedShapeRule(getTool("generate_image"), unsupported, narrowModel)).toBe(
      MATCH_CONTAINER_ASPECT_RATIO,
    );
    expect(requestedShapeRule(getTool("remove_object"), unsupported, narrowModel)).toBe(
      MATCH_IMAGE_ASPECT_RATIO,
    );
    const { plan } = planFor("generate_image", {
      params: unsupported,
      toolModel: narrowModel,
      hostTarget: { width: 1466, height: 879 },
    });
    expect(plan.shapeSource).toBe("container");
  });
});

describe("planImageRequest", () => {
  it("asks for the picked tier and shape on a generation, with no exact pixels", () => {
    const { plan, input } = planFor("generate_image", {
      tool: withSizePicker(getTool("generate_image")),
      params: { aspectRatio: "16:9", size: "1k" },
    });
    expect(plan.requestedSize).toBe("1k");
    expect(plan.requestedAspectRatio).toBe("16:9");
    expect(plan.targetDimensions).toBeUndefined();
    expect(plan.sizeToken).toBe("1k");
    expect(predictOutputPixels(plan, input)).toEqual(
      snapToOpenAiImageSize(pixelsForTier("1K", "16:9")),
    );
  });

  it("keeps an edit at its source's own size when the tool sets no size and the shape follows the source", () => {
    const source = { width: 2048, height: 1536 };
    const { plan, input } = planFor("remove_object", { targetImageResolution: source });
    expect(plan.requestedSize).toBeUndefined();
    expect(plan.requestedAspectRatio).toBe(AUTO_ASPECT_RATIO);
    expect(plan.targetDimensions).toEqual(source);
    expect(plan.sizeToken).toBe(DEFAULT_SIZE_TOKEN);
    expect(predictOutputPixels(plan, input)).toEqual(snapToOpenAiImageSize(source));
  });

  it("sizes an edit for its container but keeps its image's shape", () => {
    const container = { width: 1417, height: 945 };
    const image = { width: 800, height: 600 };
    const { plan, input } = planFor("remove_object", {
      targetImageResolution: image,
      hostTarget: container,
    });
    expect(plan.slotTarget).not.toBeNull();
    expect(plan.slotTarget?.sizeToken).toBe("2k");
    expect(plan.shapeSource).toBe("image");
    expect(plan.sizeSource).toBe("container");
    expect(plan.requestedAspectRatio).toBe("4:3");
    const expected = resolveAutoTarget(image, container)!;
    expect(plan.targetDimensions).toEqual(expected);
    // A tool with no size picker sends no tier token even when it follows the
    // container; the pixels reach the request directly. The run files its
    // measured stats under the sentinel, and so must the lookup.
    expect(plan.requestedSize).toBeUndefined();
    expect(plan.sizeToken).toBe(DEFAULT_SIZE_TOKEN);
    expect(predictOutputPixels(plan, input)).toEqual(snapToOpenAiImageSize(expected));
  });

  it("reshapes an edit to its container when the user picks Match Container", () => {
    const container = { width: 1417, height: 945 };
    const { plan } = planFor("remove_object", {
      params: { aspectRatio: MATCH_CONTAINER_ASPECT_RATIO },
      targetImageResolution: { width: 800, height: 600 },
      hostTarget: container,
    });
    expect(plan.shapeSource).toBe("container");
    expect(plan.targetDimensions).toEqual(container);
    expect(plan.requestedAspectRatio).toBe("3:2");
  });

  it("draws a new picture in the container's shape and size", () => {
    const container = { width: 1466, height: 879 };
    const { plan } = planFor("generate_image", { hostTarget: container });
    expect(plan.shapeSource).toBe("container");
    expect(plan.sizeSource).toBe("container");
    expect(plan.targetDimensions).toEqual(container);
    // No size picker, so no tier token: the container's pixels reach the
    // request directly, as they do for every other tool that follows it.
    expect(plan.requestedSize).toBeUndefined();
    expect(plan.slotTarget?.sizeToken).toBe("2k");
    expect(plan.requestedAspectRatio).toBe("16:9");
  });

  it("makes a new picture standalone a square, whatever rule is stored", () => {
    for (const aspectRatio of [MATCH_CONTAINER_ASPECT_RATIO, MATCH_IMAGE_ASPECT_RATIO, "auto"]) {
      const { plan } = planFor("generate_image", { params: { aspectRatio } });
      expect(plan.requestedAspectRatio, aspectRatio).toBe("1:1");
      expect(plan.shapeSource, aspectRatio).toBe("fixed");
      expect(plan.requestedSize, aspectRatio).toBeUndefined();
      expect(plan.targetDimensions, aspectRatio).toBeUndefined();
    }
  });

  it("captions a shape only with the named ratio a ratio model will get", () => {
    const container = { width: 1466, height: 879 };
    // A pixel model is sent the container's shape exactly: nothing to add,
    // and no pixels here (they belong to the Size row).
    const pixel = planFor("generate_image", { hostTarget: container });
    expect(describeShapeRequest(pixel.plan, pixel.input)).toBeNull();
    // A ratio model is sent the nearest named ratio, and the caption says so.
    const ratio = planFor("generate_image", { hostTarget: container, toolModel: NANO_BANANA_3 });
    expect(describeShapeRequest(ratio.plan, ratio.input)).toBe("nearest: 16:9");
    const image = planFor("remove_object", {
      targetImageResolution: { width: 1024, height: 819 },
      toolModel: { ...NANO_BANANA_3!, keepsSourceShape: false },
    });
    expect(describeShapeRequest(image.plan, image.input)).toBe("nearest: 5:4");
    // Nano Banana 3 keeps an edit's own shape when sent no ratio, so none is named.
    const kept = planFor("remove_object", {
      targetImageResolution: { width: 1024, height: 819 },
      toolModel: NANO_BANANA_3,
    });
    expect(describeShapeRequest(kept.plan, kept.input)).toBeNull();
    // A fixed ratio is its own name.
    const fixed = planFor("generate_image", {
      params: { aspectRatio: "3:2" },
      toolModel: NANO_BANANA_3,
    });
    expect(describeShapeRequest(fixed.plan, fixed.input)).toBeNull();
    // An edit whose image has not loaded has nothing to say yet.
    const unknown = planFor("remove_object", { toolModel: NANO_BANANA_3 });
    expect(describeShapeRequest(unknown.plan, unknown.input)).toBeNull();
  });

  it("takes Improve Quality's selector as the exact pixels and the smallest tier that covers them", () => {
    const hd = planFor("improve_quality", {
      params: { targetResolution: "hd" },
      targetImageResolution: { width: 1000, height: 1500 },
    });
    expect(hd.plan.upscaleTarget).toEqual({ width: 1080, height: 1620 });
    expect(hd.plan.targetDimensions).toEqual({ width: 1080, height: 1620 });
    expect(hd.plan.requestedSize).toBe("2k");

    // Inside a container the selector's token is ignored: the plan asks for
    // the container's pixels in the picture's shape.
    const auto = planFor("improve_quality", {
      params: { targetResolution: "hd" },
      targetImageResolution: { width: 1000, height: 1500 },
      hostTarget: { width: 1216, height: 1824 },
    });
    expect(auto.plan.scaleUp?.state).toBe("to-page");
    expect(auto.plan.upscaleTarget).toEqual({ width: 1216, height: 1824 });
    expect(auto.plan.targetDimensions).toEqual({ width: 1216, height: 1824 });
    expect(auto.plan.requestedSize).toBe("2k");
    expect(hd.plan.scaleUp?.state).toBe("no-container");
  });

  it("sizes break-comic's output from its input so a page is not downscaled", () => {
    const page = { width: 3508, height: 2480 };
    const { plan } = planFor("break_comic_into_images", {
      targetImageResolution: page,
      autoSizeResolution: page,
    });
    expect(plan.requestedSize).toBe("4k");
    expect(plan.autoSizeResolution).toEqual(page);
    expect(plan.requestedAspectRatio).not.toBe(AUTO_ASPECT_RATIO);
    expect(plan.targetDimensions).toBeUndefined();
  });

  it("uses a tool's hidden size default and the GIF sheet's own shape", () => {
    const tool = getTool("make_gif");
    const { plan } = planFor("make_gif", { params: { frameCount: "16" } });
    expect(plan.requestedSize).toBe(tool.hiddenSizeDefault);
    expect(plan.sizeToken).toBe("2k");
    // 16 frames lay out as a 4x4 grid, which is square.
    expect(plan.requestedAspectRatio).toBe("1:1");
  });

  it("leaves an edit's shape to a model that keeps its image's shape", () => {
    const page = { width: 2000, height: 1000 };
    const edit = (toolModel: typeof NANO_BANANA_3, hostTarget: PixelSizeLike | null = null) =>
      planFor("remove_object", { toolModel, targetImageResolution: page, hostTarget }).plan;
    expect(edit(NANO_BANANA_3).shapeLeftToModel).toBe(true);
    // Inside Bloom an edit's shape still follows its image.
    expect(edit(NANO_BANANA_3, { width: 1466, height: 733 }).shapeLeftToModel).toBe(true);
    // Sunburst is sent the image's exact pixels instead.
    expect(edit(SUNBURST).shapeLeftToModel).toBe(false);
    // A new picture has no image whose shape could be kept.
    expect(
      planFor("generate_image", { toolModel: NANO_BANANA_3, params: { aspectRatio: "16:9" } }).plan
        .shapeLeftToModel,
    ).toBe(false);
  });

  it("sends no shape and no size when the model makes the GIF itself", () => {
    const { plan, input } = planFor("make_gif", {
      toolModel: SUNBURST_2_6,
      params: { frameCount: "16" },
    });
    expect(plan.requestedAspectRatio).toBe(AUTO_ASPECT_RATIO);
    expect(plan.requestedSize).toBeUndefined();
    expect(plan.targetDimensions).toBeUndefined();
    expect(
      resolveImageSizeRequest(SUNBURST_2_6?.id, "1K", { aspectRatio: plan.requestedAspectRatio }),
    ).toBeNull();
    expect(input.toolModel?.makesAnimatedGif).toBe(true);
  });

  it("still asks Nano Banana 3 for a sheet of the frame count's shape", () => {
    const { plan } = planFor("make_gif", { toolModel: NANO_BANANA_3, params: { frameCount: "8" } });
    expect(plan.requestedAspectRatio).toBe("16:9");
    expect(plan.requestedSize).toBe("2k");
  });

  it("predicts no pixels for a model that takes a tier token instead", () => {
    const { plan, input } = planFor("generate_image", {
      toolModel: NANO_BANANA_3,
      params: { aspectRatio: "16:9" },
    });
    expect(predictOutputPixels(plan, input)).toBeNull();
  });

  it("predicts a size for a generation that sends no exact pixels", () => {
    // Standalone, a new picture is a 1k square; the prediction comes from the
    // tier and the ratio rather than from pixels the caller supplied.
    const { plan, input } = planFor("generate_image");
    expect(plan.targetDimensions).toBeUndefined();
    expect(predictOutputPixels(plan, input)).toEqual(
      snapToOpenAiImageSize(pixelsForTier("1K", "1:1")),
    );
  });

  it("files every tool with no picks and no image under the same size key as before", () => {
    // The model menu's measured-stats lookup: a tool with a hidden size
    // default files under that default, and the rest under the sentinel.
    for (const tool of TOOLS) {
      const { plan } = planFor(tool.id);
      expect(plan.sizeToken, tool.id).toBe(tool.hiddenSizeDefault ?? DEFAULT_SIZE_TOKEN);
    }
  });
});
